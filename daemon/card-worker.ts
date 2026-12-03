import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { attention } from "./board.ts";
import type { Column } from "./board.ts";
import type { CardDetails, Claim } from "./dispatcher.ts";
import type { WorkerSettings } from "./jobs.ts";
import { home, workerPidsDir, workerSessionsDir } from "./paths.ts";
import { run } from "./runner.ts";

export type Interruption = "stop" | "kill";
export type RunEnd = { error: string; interruption?: Interruption };
export type Brief = { claim: Claim; logFile: string; timeoutMinutes: number };

type Run = { controller: AbortController; interruption?: Interruption; ended: Promise<RunEnd> };

const turnVariable = "MEI_WORKER_TURN";
const stopGraceMs = 5000;
const pollMs = 250;

export class Worker {
  settings: WorkerSettings;
  private current: Run | undefined;

  constructor(settings: WorkerSettings) {
    this.settings = settings;
  }

  get running(): boolean {
    return this.current !== undefined;
  }

  work(brief: Brief, card: CardDetails, columns: Column[], allowed: string[]): Promise<RunEnd> {
    return this.start([
      "Take this card through one turn.",
      `Card with its comments and history (JSON):\n${JSON.stringify(card, null, 2)}`,
      `Board columns and descriptions (JSON):\n${JSON.stringify(columns, null, 2)}`,
      `You may finish to: ${allowed.join(", ")}.`,
    ].join("\n\n"), brief);
  }

  continue(brief: Brief): Promise<RunEnd> {
    return this.start("mei restarted and stopped your run on this card. Continue the card where you left off.", brief);
  }

  stopped(brief: Brief): Promise<RunEnd> {
    return this.start("The user stopped your run on this card. Comment what you did and what remains, then use the finish tool to hand off this card now.", brief);
  }

  finishNow(brief: Brief, reason: string): Promise<RunEnd> {
    return this.start(`${reason}. Use the finish tool to hand off this card now.`, brief);
  }

  private start(prompt: string, brief: Brief): Promise<RunEnd> {
    if (this.current) throw new Error(`${this.settings.name} is already running`);
    const controller = new AbortController();
    const current: Run = {
      controller,
      ended: this.runAgent(prompt, brief, controller.signal)
        .catch((thrown: Error) => thrown.message)
        .then(async (error) => {
          const left = await stopLeftovers(brief.claim);
          if (left.length > 0) console.error(`${this.settings.name}'s run on #${brief.claim.cardId} left processes that would not exit: ${left.join(", ")}`);
          return { error, interruption: current.interruption };
        })
        .finally(() => (this.current = undefined)),
    };
    this.current = current;
    return current.ended;
  }

  async interrupt(how: Interruption): Promise<void> {
    if (!this.current) throw new Error(`${this.settings.name} is not running`);
    this.current.interruption = how === "kill" ? "kill" : (this.current.interruption ?? "stop");
    this.current.controller.abort();
    await this.current.ended;
  }

  private async runAgent(prompt: string, { claim, logFile, timeoutMinutes }: Brief, signal: AbortSignal): Promise<string> {
    const { name, model, instructions } = this.settings;
    const { cardId } = claim;
    const { error } = await run({
      prompt,
      cwd: home,
      sessionId: claim.sessionId,
      sessionDir: workerSessionsDir,
      model,
      contextFiles: false,
      meiTools: true,
      appendSystemPrompt: `You are ${name}, working on card #${cardId}.
Use the comment tool for anything the next person needs, such as a worktree path.
Use the card tool to reread your card and its allowed finish columns.
End your turn with the finish tool, even if you are blocked; its summary tells whoever comes next what you did and what remains.
These tools act only on the card you hold. Ask for follow-up work in your handoff rather than creating other cards.
To ask the user something, or when only the user can unblock the card, finish to ${attention.name} with the question or what they need to decide in the summary; the card comes back with their answer in its comments.

${instructions}`,
      env: { MEI_HOME: home, [turnVariable]: claim.token },
      logFile,
      timeoutMinutes,
      signal,
      onStart: (pid) => {
        mkdirSync(workerPidsDir, { recursive: true });
        writeFileSync(pidFileOf(name), `${pid}\n`);
      },
    });
    return error;
  }
}

function pidFileOf(worker: string): string {
  return join(workerPidsDir, `${worker}.pid`);
}

function processesOf(claim: Claim): number[] {
  const marker = `${turnVariable}=${claim.token}`;
  return readdirSync("/proc").filter((entry) => /^\d+$/.test(entry)).map(Number).filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(marker);
    } catch {
      return false;
    }
  });
}

export async function stopLeftovers(claim: Claim): Promise<number[]> {
  const pidFile = pidFileOf(claim.worker);
  if (!existsSync(pidFile)) return [];
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    for (const pid of processesOf(claim)) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
    for (let waited = 0; waited < stopGraceMs && processesOf(claim).length > 0; waited += pollMs) await sleep(pollMs);
  }
  const left = processesOf(claim);
  if (left.length === 0) rmSync(pidFile);
  return left;
}
