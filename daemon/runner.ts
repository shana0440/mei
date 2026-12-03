import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { home } from "./paths.ts";

export type RunOptions = {
  prompt: string;
  cwd?: string;
  sessionId?: string;
  sessionDir?: string;
  model?: string;
  tools?: boolean;
  meiTools?: boolean;
  contextFiles?: boolean;
  appendSystemPrompt?: string;
  logFile?: string;
  onLine?: (line: string) => void;
  onStart?: (pid: number) => void;
  timeoutMinutes?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
};

export type RunResult = { ok: boolean; response: string; error: string; sessionId: string };

type AssistantMessage = {
  role: "assistant";
  content: { type: string; text?: string }[];
  stopReason: string;
  errorMessage?: string;
};

type StreamRecord =
  | { type: "session"; id: string }
  | { type: "message_end"; message: AssistantMessage | { role: "system" | "user" | "toolResult" } }
  | { type: "agent_settled"; aborted: boolean };

const stderrTailLength = 2000;
const stopGraceMs = 5000;

function sessionArgs({ sessionId, sessionDir }: RunOptions): string[] {
  if (!sessionId && !sessionDir) return ["--no-session"];
  return [
    ...(sessionId ? ["--session-id", sessionId] : []),
    ...(sessionDir ? ["--session-dir", sessionDir] : []),
  ];
}

function homeInstructions(cwd: string): string {
  const file = join(home, "AGENTS.md");
  if (!existsSync(file)) return "";
  const homeDir = realpathSync(home);
  for (let folder = realpathSync(cwd); ; folder = dirname(folder)) {
    if (folder === homeDir) return "";
    if (folder === dirname(folder)) break;
  }
  return `## mei home instructions (${file})\n\nResolve relative paths in these instructions from ${home}.\n\n${readFileSync(file, "utf8")}`;
}

function runArgs(options: RunOptions, cwd: string): string[] {
  const appendSystemPrompt = [
    options.contextFiles === false ? "" : homeInstructions(cwd),
    options.appendSystemPrompt,
  ].filter(Boolean).join("\n\n");
  return [
    "--mode",
    "json",
    "--no-notify",
    ...(options.meiTools ? ["--extension", join(import.meta.dirname, "mcp-extension.ts")] : ["--no-mcp"]),
    ...sessionArgs(options),
    ...(options.model ? ["--model", options.model] : []),
    ...(options.tools === false ? ["--no-tools"] : []),
    ...(options.contextFiles === false ? ["--no-context-files"] : []),
    ...(appendSystemPrompt ? ["--append-system-prompt", appendSystemPrompt] : []),
    "--",
    options.prompt,
  ];
}

async function* lines(stream: AsyncIterable<string>): AsyncGenerator<string> {
  let rest = "";
  for await (const chunk of stream) {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    yield* parts;
  }
  if (rest) yield rest;
}

function responseText(message: AssistantMessage | undefined): string {
  return (message?.content ?? []).map((block) => (block.type === "text" ? block.text : "")).join("");
}

function messageFailure(message: AssistantMessage | undefined): string | undefined {
  if (message?.stopReason !== "error" && message?.stopReason !== "aborted") return undefined;
  return `the last assistant message stopped with ${message.stopReason}: ${message.errorMessage ?? "no message"}`;
}

export async function run(options: RunOptions): Promise<RunResult> {
  const { logFile, onLine } = options;
  if (logFile) mkdirSync(dirname(logFile), { recursive: true });

  const { timeoutMinutes, signal } = options;
  const stoppable = timeoutMinutes !== undefined || signal !== undefined;
  const cwd = options.cwd ?? home;
  const child = spawn("pi-bolt", runArgs(options, cwd), {
    cwd,
    env: {
      ...process.env,
      ...options.env,
      ...(options.meiTools ? {
        MEI_NODE: process.execPath,
        MEI_MCP_SERVER: join(import.meta.dirname, "mcp.ts"),
        MEI_HOME: home,
        MEI_CWD: cwd,
        MEI_SESSION_ID: options.sessionId ?? "",
      } : {}),
    },
    detached: stoppable,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.pid !== undefined) options.onStart?.(child.pid);
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal);
    } catch {}
  };
  let stopped: string | undefined;
  let forceKill: NodeJS.Timeout | undefined;
  const stop = (reason: string) => {
    if (stopped) return;
    stopped = reason;
    signalGroup("SIGTERM");
    forceKill = setTimeout(() => signalGroup("SIGKILL"), stopGraceMs);
  };
  child.on("close", () => clearTimeout(forceKill));
  const timeout =
    timeoutMinutes === undefined
      ? undefined
      : setTimeout(() => stop(`the run took longer than ${timeoutMinutes} minutes and was stopped`), timeoutMinutes * 60_000);
  const cancel = () => stop("the run was cancelled");
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const exitFailure = new Promise<string | undefined>((resolve) => {
    child.on("error", (error) => resolve(`pi-bolt did not start: ${error.message}`));
    child.on("close", (code, signal) =>
      resolve(code === 0 ? undefined : `pi-bolt exited with ${signal ?? `status ${code}`}`),
    );
  });

  let stderrTail = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-stderrTailLength);
    if (logFile) appendFileSync(`${logFile}.stderr`, chunk);
  });

  let sessionId = options.sessionId ?? "";
  let lastAssistant: AssistantMessage | undefined;
  let aborted: boolean | undefined;

  let streamFailure: string | undefined;
  try {
    for await (const line of lines(child.stdout.setEncoding("utf8"))) {
      if (logFile) appendFileSync(logFile, `${line}\n`);
      onLine?.(line);
      const record: StreamRecord = JSON.parse(line);
      if (record.type === "session") sessionId = record.id;
      if (record.type === "message_end" && record.message.role === "assistant" && aborted === undefined) {
        lastAssistant = record.message;
      }
      if (record.type === "agent_settled") aborted ??= record.aborted;
    }
  } catch (error) {
    streamFailure = `could not read the agent stream: ${(error as Error).message}`;
    if (stoppable) stop(streamFailure);
    else child.kill("SIGTERM");
  }

  const exitError = await exitFailure;
  clearTimeout(timeout);
  signal?.removeEventListener("abort", cancel);
  const failure =
    stopped ??
    streamFailure ??
    exitError ??
    (aborted === undefined ? "the stream ended without agent_settled" : undefined) ??
    (aborted ? "the run was aborted" : undefined) ??
    messageFailure(lastAssistant);

  return {
    ok: !failure,
    response: responseText(lastAssistant),
    error: failure ? [failure, stderrTail.trim()].filter(Boolean).join("\n") : "",
    sessionId,
  };
}
