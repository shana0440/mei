import { EventEmitter, once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { attention, Board, loadBoard, workersCanTakeFrom } from "./board.ts";
import { Dispatcher } from "./dispatcher.ts";
import { runCommand } from "./client.ts";
import { loadConfig } from "./config.ts";
import type { Config } from "./config.ts";
import { openDb } from "./db.ts";
import { canTake, deleteJob, deleteWorker, describeJobNamed, describeJobs, listJobs, listWorker, listWorkerDefinitions, loadTeam, markCards, nobodyCanTake, saveTeam, setPaused, workerDefinition } from "./jobs.ts";
import type { Team } from "./jobs.ts";
import {
  addEvent,
  backgroundTasks,
  getEvent,
  lastFinishedId,
  markFailed,
  publishedAfter,
  recentEvents,
  recoverRunning,
  takingOverScript,
} from "./inbox.ts";
import type { BackgroundTask, CardReport, EventType, InboxEvent } from "./inbox.ts";
import { boardPath, chatSessionsDir, configPath, dbPath, home, logsDir, memoryDir, notebooksDir, socketPath } from "./paths.ts";
import { run } from "./runner.ts";
import { maxScriptAttempts } from "./script.ts";
import type { ScriptTask } from "./script.ts";
import { startScheduler } from "./scheduler.ts";
import { changeSchedules } from "./schedules.ts";
import { conversation, findSession, shortTermMemory } from "./sessions.ts";
import { startServer } from "./server.ts";
import { copyMissingToHome } from "./template.ts";
import { listTimers, queueDream, setIdleTimer, syncTimers } from "./timers.ts";
import { startWorker } from "./worker.ts";
import type { Deps } from "./worker.ts";

const maxAttempts = 3;

function removeFilesExcept(dir: string, keep: (file: string) => boolean): void {
  mkdirSync(dir, { recursive: true });
  for (const file of readdirSync(dir)) {
    if (!keep(file)) rmSync(join(dir, file), { recursive: true, force: true });
  }
}

await runCommand(async () => {
  copyMissingToHome();
  let config = loadConfig(configPath);
  mkdirSync(logsDir, { recursive: true });
  const db = openDb(dbPath);
  const board = new Board(db, loadBoard(boardPath));
  board.checkFits(board.settings, boardPath);
  const dispatcher = new Dispatcher(db, board, ({ id, title, column, sessionId }, summary, takenFrom) => {
    const report: CardReport = {
      cardId: id,
      title,
      column,
      summary,
      waitsForUser: column === attention.name,
      takenFrom,
      sessionId: (sessionId !== null && findSession(db, sessionId)?.id) || randomUUID(),
    };
    addEvent(db, { type: "card.report", payload: report }, Date.now());
    wake();
  });
  let team: Team;
  const setTeam = (next: Team) => {
    team = next;
    dispatcher.updateWorkers(next);
  };
  setTeam(loadTeam(board.settings));
  const progress = new EventEmitter();
  const deps: Deps = {
    db,
    config,
    run,
    rearm: () => rearm(),
    onLine: (eventId, line) => progress.emit(`line:${eventId}`, line),
    onStarted: (event) => progress.emit("started", event),
    onFinished: (event) => {
      const origin = event.type === "task.background" ? event.payload.origin
        : event.type === "task.script" ? event.payload.sessionId : undefined;
      const inSession: EventType[] = ["user.message", "task.background", "task.script", "card.report", "timer.fired"];
      const sessions = inSession.includes(event.type) ? [event.sessionId, origin] : [];
      for (const id of new Set(sessions)) {
        if (id && findSession(db, id)) setIdleTimer(db, id, Date.now() + config.idle.afterMinutes * 60_000);
      }
      deps.rearm();
      progress.emit(`finished:${event.id}`, event);
      progress.emit("finished");
    },
  };
  recoverRunning(db, maxAttempts, Date.now());
  syncTimers(db, config, Date.now());
  const { wake, cancel } = startWorker(deps);
  const rearm = startScheduler(deps, wake);
  wake();

  function apply(next: Config): void {
    db.exec("BEGIN");
    try {
      syncTimers(db, next, Date.now());
      db.prepare("UPDATE timers SET due_at = due_at + ? WHERE kind = 'idle' AND status = 'active'").run(
        (next.idle.afterMinutes - config.idle.afterMinutes) * 60_000,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    config = next;
    deps.config = next;
    rearm();
  }

  await startServer(socketPath, {
    chat: async ({ text, debug }, send) => {
      const id = addEvent(db, { type: "user.message", payload: { text } }, Date.now());
      if (debug) progress.on(`line:${id}`, (line: string) => send(JSON.parse(line)));
      wake();
      const [event]: InboxEvent[] = await once(progress, `finished:${id}`);
      progress.removeAllListeners(`line:${id}`);
      if (event.error !== null) throw new Error(event.error);
      return { result: event.result ?? "", topic: event.topic ?? "" };
    },
    history: ({ sessionId }) => ({ messages: conversation(db, sessionId) }),
    dream: () => {
      const eventId = queueDream(db, Date.now());
      if (eventId === undefined) throw new Error("No summaries are waiting for dream");
      wake();
      return { eventId };
    },
    job: ({ name }) => {
      const schedule = config.schedules.find((candidate) => candidate.name === name);
      if (!schedule) throw new Error(`No schedule is named "${name}"`);
      const { spec, enabled, ...payload } = schedule;
      const eventId = addEvent(db, { type: "timer.fired", payload }, Date.now());
      wake();
      return { eventId };
    },
    listen: async ({ after }, send, closed) => {
      let cursor = after ?? lastFinishedId(db);
      const publish = () => {
        for (const event of publishedAfter(db, cursor)) {
          send(event);
          cursor = event.id;
        }
      };
      progress.on("finished", publish);
      progress.on("started", send);
      publish();
      await closed;
      progress.off("finished", publish);
      progress.off("started", send);
      return {};
    },
    task: ({ text, at, say, fromSession }) => {
      const now = Date.now();
      if (at !== undefined && at < now - 60_000) throw new Error(`${new Date(at).toLocaleString()} is in the past`);
      const session = fromSession === undefined ? undefined : findSession(db, fromSession);
      const payload: BackgroundTask = {
        text,
        origin: fromSession,
        say: say ?? false,
        role: session?.role || config.router.defaultRole,
        model: session?.model ?? undefined,
        folder: session?.folder || home,
      };
      const eventId = addEvent(db, { type: "task.background", payload, runAt: at }, now);
      rearm();
      return { eventId };
    },
    watch: ({ command, folder, fromSession }) => {
      const sessionId = fromSession ?? randomUUID();
      const takingOver = takingOverScript(db, sessionId)?.payload;
      const attempt = (takingOver?.attempt ?? 0) + 1;
      if (attempt > maxScriptAttempts) {
        throw new Error(`This script was started ${maxScriptAttempts} times already; report to the user instead of starting it again`);
      }
      const payload: ScriptTask = { command, folder, sessionId, attempt };
      const eventId = addEvent(db, { type: "task.script", payload }, Date.now());
      wake();
      return { eventId };
    },
    tasks: () => ({ tasks: backgroundTasks(db), timeoutMinutes: config.background.timeoutMinutes }),
    cancel: ({ eventId }) => {
      const event = getEvent(db, eventId);
      if (event?.type !== "task.background" && event?.type !== "task.script") throw new Error(`No background task is numbered ${eventId}`);
      if (event.status === "done" || event.status === "failed") throw new Error(`Background task #${eventId} has already finished`);
      if (event.status === "pending") {
        markFailed(db, eventId, "Cancelled", Date.now());
        deps.onFinished(getEvent(db, eventId) ?? event);
        return {};
      }
      if (event.step !== "background" && event.step !== "script") throw new Error(`Background task #${eventId} is already reporting back`);
      cancel(eventId);
      return {};
    },
    reload: () => {
      const nextConfig = loadConfig(configPath);
      const nextBoard = loadBoard(boardPath);
      board.checkFits(nextBoard, boardPath);
      const nextTeam = loadTeam(nextBoard);
      apply(nextConfig);
      board.settings = nextBoard;
      setTeam(nextTeam);
      dispatcher.recover();
      return {};
    },
    schedules: () => {
      const timers = listTimers(db);
      return {
        schedules: config.schedules.map((schedule) => ({
          ...schedule,
          dueAt: timers.find((timer) => timer.kind === "schedule" && timer.name === schedule.name)?.dueAt ?? null,
        })),
      };
    },
    schedule: ({ change }) => {
      apply(changeSchedules(change));
      return {};
    },
    reset: () => {
      if (db.prepare("SELECT 1 FROM events WHERE status = 'running' AND step NOT IN ('command', 'script')").get()) {
        throw new Error("mei is working. Wait for it to finish, then try resetting again.");
      }
      const unfinished = recentEvents(db, 0);
      const lastId = Number(db.prepare("SELECT MAX(id) AS id FROM events").get()?.id ??
        db.prepare("SELECT value FROM kv WHERE key = 'eventId'").get()?.value ?? 0);
      db.exec("BEGIN");
      try {
        db.exec(`DELETE FROM events WHERE NOT (
            type IN ('timer.fired', 'task.background', 'task.script', 'card.report') AND status IN ('pending', 'running')
            OR type = 'timer.fired' AND status = 'done'
          );
          DELETE FROM sessions WHERE id NOT IN (SELECT json_extract(payload, '$.sessionId') FROM events WHERE type = 'task.script');
          UPDATE sessions SET summary = NULL;
          DELETE FROM timers WHERE kind = 'idle'`);
        db.prepare("INSERT INTO kv (key, value) VALUES ('eventId', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
          .run(String(lastId));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      for (const path of [memoryDir, notebooksDir]) {
        rmSync(path, { recursive: true, force: true });
        mkdirSync(path, { recursive: true });
      }
      const keptSessions = db.prepare("SELECT id FROM sessions").all().map(({ id }) => String(id));
      removeFilesExcept(chatSessionsDir, (file) => keptSessions.some((id) => file.endsWith(`${id}.jsonl`)));
      const keptIds = db.prepare("SELECT id FROM events").all().map(({ id }) => String(id));
      removeFilesExcept(logsDir, (file) => keptIds.includes(file.split(".")[0]));
      for (const event of unfinished.filter(({ id }) => !getEvent(db, id))) {
        progress.emit(`finished:${event.id}`, { ...event, error: "Cleared by memory reset" });
      }
      rearm();
      return {};
    },
    heldCard: ({ turnToken }) => dispatcher.heldCard(turnToken),
    settings: () => ({ roles: config.roles, jobs: listJobs(), workers: listWorkerDefinitions() }),
    saveTeam: ({ change }) => {
      const { team, revision } = saveTeam(board.settings, change);
      setTeam(team);
      return { revision };
    },
    deleteJob: ({ name, revision }) => {
      setTeam(deleteJob(board.settings, name, revision));
      return {};
    },
    deleteWorker: ({ name, revision }) => {
      const holds = dispatcher.listCards().find((card) => card.holder === name);
      setTeam(deleteWorker(board.settings, name, holds, revision));
      return {};
    },
    board: () => ({ columns: markCards(team, dispatcher.listColumns()) }),
    columns: () => ({ columns: board.settings.columns.map((column) => ({ ...column, workersTakeFrom: workersCanTakeFrom(column) })) }),
    card: ({ id }) => ({ card: dispatcher.card(id) }),
    tags: () => {
      const tags = [...dispatcher.listCards().flatMap((card) => card.tags), ...team.workers.flatMap((worker) => worker.requiresTags)];
      return { tags: [...new Set(tags)].sort() };
    },
    delegateCard: ({ card, suitableWorkers }) => dispatcher.delegate(team, card, suitableWorkers),
    addCard: ({ card }) => {
      const id = dispatcher.create(card, "user");
      return { id, nobodyCanTake: nobodyCanTake(team, dispatcher.card(id)) };
    },
    editCard: ({ edit, turnToken }) => {
      dispatcher.edit(edit, turnToken);
      return {};
    },
    finishCard: ({ id, to, summary, turnToken }) => {
      dispatcher.recordHandoff(id, turnToken, to, summary);
      return {};
    },
    jobs: () => ({ jobs: describeJobs() }),
    jobDetails: ({ name }) => ({ job: describeJobNamed(name) }),
    workers: () => {
      const all = dispatcher.listCards();
      return { workers: team.workers.map((worker) => listWorker(worker, all)) };
    },
    worker: ({ name }) => {
      const worker = team.workers.find((candidate) => candidate.name === name);
      if (!worker) throw new Error(`No worker is named "${name}"`);
      const all = dispatcher.listCards();
      return { worker: { ...listWorker(worker, all), canTake: all.filter((card) => canTake(worker, card)), definition: workerDefinition(name) } };
    },
    stopWorker: async ({ name, kill }) => ({ cardId: await dispatcher.stop(name, kill ? "kill" : "stop") }),
    pauseWorker: ({ name, paused }) => {
      setTeam(setPaused(board.settings, name, paused));
      return {};
    },
    status: () => ({
      events: recentEvents(db, 10),
      timers: listTimers(db),
      shortTerm: shortTermMemory(db),
    }),
  });

  dispatcher.recover();
  console.log("mei daemon started");
});
