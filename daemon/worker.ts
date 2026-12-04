import { randomUUID } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Config, ScheduledJob } from "./config.ts";
import {
  getEvent,
  handOff,
  keepSession,
  lastRun,
  markDone,
  markFailed,
  markRunning,
  nextAt,
  nextCommand,
  schedulesWaitingForCommand,
  stepAfter,
  waitingAt,
} from "./inbox.ts";
import type { EventOf, EventType, InboxEvent, Step, StepOutput } from "./inbox.ts";
import { commitMemory } from "./memory.ts";
import { backgroundSkillPath, boardSkillPath, chatSessionsDir, dreamPromptPath, home, logsDir, summarizePromptPath } from "./paths.ts";
import { fillPrompt } from "./prompts.ts";
import { contextFor, findRole, firstWords, route } from "./router.ts";
import { describeEnd, maxScriptAttempts, runScript, scriptFiles, watchScript } from "./script.ts";
import type { run } from "./runner.ts";
import {
  conversation,
  describeSummaries,
  findSession,
  forgetSummaries,
  openSession,
  saveSummary,
  shortTermMemory,
} from "./sessions.ts";
import { voice } from "./voice.ts";
import type { About } from "./voice.ts";

export type Deps = {
  db: DatabaseSync;
  config: Config;
  run: typeof run;
  rearm: () => void;
  onLine: (eventId: number, line: string) => void;
  onStarted: (event: InboxEvent) => void;
  onFinished: (event: InboxEvent) => void;
};

export type Worker = { wake: () => void; cancel: (eventId: number) => void };

type Work<Event = InboxEvent> = (event: Event, deps: Deps, signal: AbortSignal) => Promise<StepOutput>;
type AgentEventType = Exclude<EventType, "task.background">;
type AgentWork = { [T in AgentEventType]: Work<EventOf<T>> };

function noStep(event: InboxEvent, step: Step): Error {
  return new Error(`Event #${event.id} (${event.type}) has no ${step} step`);
}

const watchHint = `Never leave a process running when your turn ends. Use the watch tool for a script that runs longer than a few minutes, as ${backgroundSkillPath} says: mei watches it and wakes you with how it ended.`;

const backgroundHint = `## Background tasks

For immediate project work, Task board routing takes precedence regardless of duration: delegate to a suitable worker or handle the fallback in this conversation. Duration alone is not a reason to delegate again. When the user explicitly requests an independent background run or something done or said later, follow ${backgroundSkillPath}, then tell the user you will report back.

${watchHint}`;

const boardHint = `## Task board

Answer ordinary questions conversationally. Handle routine bookkeeping and mei configuration directly using mei's tools and the relevant skills. For other requested work, follow ${boardSkillPath}: read the actual workers' capabilities and delegate only when one genuinely fits; otherwise do the work yourself when possible. When the user answers a question from a card, follow that skill to put the answer on the card.`;

const inBackground = `You are running as a background task: the user is not here to answer questions, so decide for yourself and report what you did.

${watchHint}`;

export function startWorker(deps: Deps): Worker {
  const { db } = deps;
  const running = new Map<number, AbortController>();
  const perform = async (event: InboxEvent) => {
    await performStep(deps, event, running);
    wake();
  };
  const next = (step: Step) => () => nextAt(db, step, Date.now());
  const lanes = [
    oneAtATimePer(() => schedulesWaitingForCommand(db), (name) => nextCommand(db, name), perform),
    oneAtATime(next("agent"), perform),
    oneAtATime(next("background"), perform),
    oneAtATime(next("voice"), perform),
    () => waitingAt(db, "script", Date.now()).forEach(perform),
  ];
  const wake = () => lanes.forEach((nudge) => nudge());
  return { wake, cancel: (eventId) => running.get(eventId)?.abort() };
}

function oneAtATime(next: () => InboxEvent | undefined, perform: (event: InboxEvent) => Promise<void>): () => void {
  let nudge = () => {};
  void (async () => {
    for (;;) {
      await new Promise<void>((resolve) => (nudge = resolve));
      for (let event = next(); event; event = next()) await perform(event);
    }
  })();
  return () => nudge();
}

function oneAtATimePer(
  keys: () => string[],
  next: (key: string) => InboxEvent | undefined,
  perform: (event: InboxEvent) => Promise<void>,
): () => void {
  const queues = new Map<string, () => void>();
  return () => {
    for (const key of keys()) {
      if (!queues.has(key)) queues.set(key, oneAtATime(() => next(key), perform));
      queues.get(key)?.();
    }
  };
}

async function performStep(deps: Deps, event: InboxEvent, running: Map<number, AbortController>): Promise<void> {
  const { db } = deps;
  markRunning(db, event.id, Date.now());
  if (event.step === "background" || event.step === "script") deps.onStarted(getEvent(db, event.id) ?? event);
  const controller = new AbortController();
  running.set(event.id, controller);
  try {
    const done = await work[event.step](event, deps, controller.signal);
    const next = stepAfter(event);
    if (next) return handOff(db, event.id, next, done);
    markDone(db, event.id, done, Date.now());
  } catch (error) {
    markFailed(db, event.id, (error as Error).message, Date.now());
  } finally {
    running.delete(event.id);
  }
  deps.onFinished(getEvent(db, event.id) ?? event);
}

const work: Record<Step, Work> = {
  command: async (event, deps) => {
    if (event.type !== "timer.fired" || !("command" in event.payload)) throw noStep(event, "command");
    const job = event.payload;
    const output = await runScript({ ...job, env: { MEI_LAST_RUN: lastRunText(deps.db, job) }, logFile: logFileOf(event) });
    return { output, topic: job.name };
  },
  script: async (event, _deps, signal) => {
    const files = scriptFiles(event.id);
    if (event.type !== "task.script") throw noStep(event, "script");
    const status = await watchScript(event.payload, files, signal);
    return { output: describeEnd(status, Date.now() - (event.startedAt ?? Date.now()), files) };
  },
  agent: (event, deps, signal) => {
    if (event.type === "task.background") throw noStep(event, "agent");
    return workAsAgent(event, deps, signal);
  },
  background: async (event, deps, signal) => {
    if (event.type !== "task.background") throw noStep(event, "background");
    const { text, role: roleName, model, folder } = event.payload;
    const role = findRole(deps.config, roleName, model);
    const sessionId = randomUUID();
    keepSession(deps.db, event.id, { sessionId });
    const topic = firstWords(text);
    const context = contextFor(undefined, shortTermMemory(deps.db));
    openSession(deps.db, { id: sessionId, topic, role: role.name, model, folder, context });
    const { ok, response, error } = await deps.run({
      prompt: text,
      cwd: folder,
      sessionId,
      sessionDir: chatSessionsDir,
      model: role.model,
      meiTools: true,
      appendSystemPrompt: [context, inBackground].filter(Boolean).join("\n\n"),
      logFile: logFileOf(event),
      timeoutMinutes: deps.config.background.timeoutMinutes,
      signal,
    });
    if (!ok) throw new Error(response ? `${error}\n\nWhat it had so far:\n${response}` : error);
    return { output: response, sessionId, topic: `${topic} · ${role.name}` };
  },
  voice: async (event, deps) => {
    const answer = event.handoff ?? (event.type === "task.background" ? event.payload.text : null);
    if (answer === null) throw noStep(event, "voice");
    return { output: await voice(deps, { about: aboutOf(event), answer, logFile: logFileOf(event) }) };
  },
};

function aboutOf(event: InboxEvent): About {
  if (event.type === "user.message") return { message: event.payload.text };
  if (event.type === "timer.fired") return { schedule: event.payload.name };
  if (event.type === "task.script") return { script: event.payload.command };
  if (event.type === "card.report") return { card: event.payload.title, column: event.payload.column };
  if (event.type !== "task.background") throw noStep(event, "voice");
  const { text, say } = event.payload;
  if (!say) return { task: text };
  return { reminder: true, minutesLate: Math.max(0, Math.round((Date.now() - (event.runAt ?? Date.now())) / 60_000)) };
}

function workAsAgent<T extends AgentEventType>(event: EventOf<T>, deps: Deps, signal: AbortSignal): Promise<StepOutput> {
  const agentWork: AgentWork[T] = agentWorkByType[event.type];
  return agentWork(event, deps, signal);
}

const agentWorkByType: AgentWork = {
  "user.message": async (event, deps) => {
    const { text } = event.payload;
    const logFile = logFileOf(event);
    const onLine = (line: string) => deps.onLine(event.id, line);

    const { sessionId, topic, role, modelOverride, folder, isNew, reason, context } = await route(deps, text);
    keepSession(deps.db, event.id, { sessionId });
    openSession(deps.db, { id: sessionId, topic, role: role.name, model: modelOverride, folder, context });
    const routeLine = JSON.stringify({ type: "mei_route", sessionId, topic, role: role.name, folder, isNew, reason });
    appendFileSync(logFile, `${routeLine}\n`);
    onLine(routeLine);

    const { ok, response, error } = await deps.run({
      prompt: text,
      cwd: folder,
      sessionId,
      sessionDir: chatSessionsDir,
      model: role.model,
      meiTools: true,
      appendSystemPrompt: [context, boardHint, backgroundHint].filter(Boolean).join("\n\n"),
      logFile,
      onLine,
    });
    if (!ok) throw new Error(error);
    return { output: response, sessionId, topic: `${topic} · ${role.name}` };
  },
  "task.script": (event, deps, signal) => {
    const { command, folder, sessionId, attempt } = event.payload;
    const next =
      attempt < maxScriptAttempts
        ? `If it did not, find out why, fix it, and start it again with the watch tool, never in the foreground, which mei allows ${maxScriptAttempts - attempt} more times.`
        : "mei will not start it again, so if it did not, say why and what you would try next.";
    return resumeSession(event, deps, signal, {
      sessionId,
      newTopic: firstWords(command),
      prompt: `The script you started with the watch tool has ended: \`${command}\`, run in ${folder}. ${event.handoff}\n\nCheck whether it did what it was meant to do. ${next} Then report to the user what came of it.`,
      instructions: inBackground,
    });
  },
  "card.report": (event, deps, signal) => {
    const { cardId, title, column, summary, waitsForUser, takenFrom, sessionId } = event.payload;
    const decide = waitsForUser
      ? ` The card waits in ${column} until the user decides what happens next, so ask them what they need to answer or decide. When they answer, put it on the card and move the card back to ${takenFrom}, where the last worker took it from, as ${boardSkillPath} says.`
      : "";
    return resumeSession(event, deps, signal, {
      sessionId,
      newTopic: title,
      prompt: `Card #${cardId} "${title}" on the task board moved to ${column}: ${summary}\n\nUse the card tool to read #${cardId} and its comments and history, then tell the user what happened, with the card's number.${decide}`,
    });
  },
  "timer.fired": async (event, deps) => {
    const job = event.payload;
    if (!("prompt" in job)) throw noStep(event, "agent");
    const output = event.handoff;
    const sessionId = randomUUID();
    const role = findRole(deps.config, job.role).name;
    openSession(deps.db, { id: sessionId, topic: job.name, role, model: job.role === undefined ? job.model : undefined, folder: home, context: "" });
    keepSession(deps.db, event.id, { sessionId });
    const { ok, response, error } = await deps.run({
      sessionId,
      sessionDir: chatSessionsDir,
      meiTools: true,
      prompt: fillPrompt(readFileSync(join(home, job.prompt), "utf8"), {
        now: new Date().toLocaleString(),
        last_run: lastRunText(deps.db, job),
        sessions_dir: chatSessionsDir,
        ...(output === null ? {} : { output }),
      }),
      model: job.model,
      logFile: logFileOf(event),
    });
    if (!ok) throw new Error(error);
    return { output: response, sessionId, topic: job.name };
  },
  "session.idle": async (event, deps) => {
    const { sessionId } = event.payload;
    const transcript = readdirSync(chatSessionsDir).find((file) => file.endsWith(`${sessionId}.jsonl`));
    if (!transcript) throw new Error(`No transcript for session ${sessionId} in ${chatSessionsDir}`);
    const { ok, response, error } = await deps.run({
      prompt: fillPrompt(readFileSync(summarizePromptPath, "utf8"), {
        transcript: join(chatSessionsDir, transcript),
        now: new Date().toLocaleString(),
      }) + `\n\nUser-facing conversation, including later replies (JSON):\n${JSON.stringify(conversation(deps.db, sessionId))}`,
      model: deps.config.idle.model,
      logFile: logFileOf(event),
    });
    if (!ok) throw new Error(error);
    saveSummary(deps.db, sessionId, response, Date.now());
    return { output: response, sessionId };
  },
  dream: async (event, deps) => {
    const summaries = shortTermMemory(deps.db);
    if (summaries.length === 0) return { output: "No summaries to write into memory", topic: "dream" };
    await commitMemory(`Before dream ${event.id}`);
    const { ok, response, error } = await deps.run({
      prompt: fillPrompt(readFileSync(dreamPromptPath, "utf8"), {
        summaries: describeSummaries(summaries),
        now: new Date().toLocaleString(),
      }),
      model: deps.config.dream.model,
      logFile: logFileOf(event),
    });
    if (!ok) throw new Error(error);
    await commitMemory(`Dream ${event.id}`);
    forgetSummaries(deps.db, summaries);
    return { output: response, topic: "dream" };
  },
};

type Resumption = { sessionId: string; newTopic: string; prompt: string; instructions?: string };

async function resumeSession(
  event: InboxEvent,
  deps: Deps,
  signal: AbortSignal,
  { sessionId, newTopic, prompt, instructions }: Resumption,
): Promise<StepOutput> {
  const session = findSession(deps.db, sessionId);
  const role = findRole(deps.config, session?.role, session?.model);
  const topic = session?.topic ?? newTopic;
  const folder = session?.folder || home;
  const context = session?.context ?? contextFor(undefined, shortTermMemory(deps.db));
  openSession(deps.db, { id: sessionId, topic, role: role.name, model: session?.model, folder, context });
  const { ok, response, error } = await deps.run({
    prompt,
    cwd: folder,
    sessionId,
    sessionDir: chatSessionsDir,
    model: role.model,
    meiTools: true,
    appendSystemPrompt: [context, instructions].filter(Boolean).join("\n\n"),
    logFile: logFileOf(event),
    timeoutMinutes: deps.config.background.timeoutMinutes,
    signal,
  });
  if (!ok) throw new Error(response ? `${error}\n\nWhat it had so far:\n${response}` : error);
  return { output: response, sessionId, topic: `${topic} · ${role.name}` };
}

function logFileOf(event: InboxEvent): string {
  return join(logsDir, `${event.id}.jsonl`);
}

function lastRunText(db: DatabaseSync, job: ScheduledJob): string {
  const at = lastRun(db, job.name);
  return at === undefined ? "never" : new Date(at).toISOString();
}
