import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Board, BoardSettings, Column } from "./board.ts";
import type { CardDetails, Claim, Dispatcher } from "./dispatcher.ts";
import { canTake } from "./jobs.ts";
import type { Team, Worker } from "./jobs.ts";
import { home, logsDir, workerSessionsDir } from "./paths.ts";
import { run } from "./runner.ts";

type Brief = { card: CardDetails; columns: Column[]; waitingForUser: string; logFile: string };

const openings = {
  work: "Take this card through one turn.",
  continue: "mei restarted and stopped your run on this card. Continue the card where you left off.",
};
const finishNow = (failure: string) => `${failure}. Finish this card now with mei board finish.`;

const turnVariable = "MEI_WORKER_TURN";
const stopGraceMs = 5000;
const pollMs = 250;

class CardWorker {
  private readonly settings: Worker;
  private readonly claim: Claim;
  private readonly timeoutMinutes: number;

  constructor(settings: Worker, claim: Claim, timeoutMinutes: number) {
    this.settings = settings;
    this.claim = claim;
    this.timeoutMinutes = timeoutMinutes;
  }

  async run(opening: string, { card, columns, waitingForUser, logFile }: Brief): Promise<string> {
    const allowed = columns.find((column) => column.name === card.column)?.movesTo ?? [];
    const { error } = await run({
      prompt: [
        opening,
        `Card and history (JSON):\n${JSON.stringify(card, null, 2)}`,
        `Board columns and descriptions (JSON):\n${JSON.stringify(columns, null, 2)}`,
        `You may finish to: ${allowed.join(", ") || "no column; report the problem in a comment"}.`,
      ].join("\n\n"),
      cwd: home,
      sessionId: this.claim.sessionId,
      sessionDir: workerSessionsDir,
      model: this.settings.model,
      contextFiles: false,
      appendSystemPrompt: `You are ${this.settings.name}, doing the ${this.settings.job} job on card #${card.id}.
Comment anything the next person needs, such as a worktree path, with mei board comment ${card.id} "...".
End your turn with mei board finish ${card.id} --to <column> --summary "...", even if you are blocked; the summary tells whoever comes next what you did and what remains. To ask the user something, comment the question and finish to ${waitingForUser}.

${this.settings.instructions}`,
      env: { MEI_HOME: home, [turnVariable]: this.claim.token },
      logFile,
      timeoutMinutes: this.timeoutMinutes,
    });
    return error;
  }
}

async function takeTurn(dispatcher: Dispatcher, board: Board, worker: CardWorker, claim: Claim, limits: BoardSettings, opening: string): Promise<void> {
  let next = opening;
  let failure: string | undefined;
  for (let resumesLeft = limits.correctiveResumes; ; resumesLeft--) {
    if (dispatcher.runsOn(claim.cardId) >= limits.maxRunsPerCard) {
      failure = failure ? `${failure}; the card reached max_runs_per_card` : "The card reached max_runs_per_card";
      break;
    }
    const runId = dispatcher.startRun(claim);
    const { columns, waitingForUser } = board.settings;
    const brief = { card: dispatcher.card(claim.cardId), columns, waitingForUser, logFile: join(logsDir, `worker-${runId}.jsonl`) };
    const error = await worker.run(next, brief).catch((thrown: Error) => thrown.message);
    try {
      if (dispatcher.release(claim)) return;
      failure = error ? `${error}; the run ended without a valid finish` : "The run ended without a valid finish";
    } catch (invalid) {
      failure = `The recorded finish is no longer valid: ${(invalid as Error).message}`;
    }
    dispatcher.failRun(runId, failure);
    if (resumesLeft <= 0) break;
    next = finishNow(failure);
  }
  dispatcher.sendToAttention(claim, failure);
}

function processesOf(token: string): number[] {
  const marker = `${turnVariable}=${token}`;
  return readdirSync("/proc").filter((entry) => /^\d+$/.test(entry)).map(Number).filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(marker);
    } catch {
      return false;
    }
  });
}

async function stopLeftovers(token: string): Promise<number[]> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    for (const pid of processesOf(token)) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
    for (let waited = 0; waited < stopGraceMs && processesOf(token).length > 0; waited += pollMs) await sleep(pollMs);
  }
  return processesOf(token);
}

export function startTurns(dispatcher: Dispatcher, board: Board, currentTeam: () => Team) {
  const running = new Set<string>();
  const begin = (settings: Worker, claim: Claim, opening: string) => {
    const limits = board.settings;
    void takeTurn(dispatcher, board, new CardWorker(settings, claim, limits.runTimeoutMinutes), claim, limits, opening)
      .catch((error) => console.error(`Worker ${claim.worker} on #${claim.cardId}: ${(error as Error).message}; the card stays held`))
      .finally(() => running.delete(claim.worker));
  };
  const workerToContinue = async (claim: Claim): Promise<Worker | undefined> => {
    const left = await stopLeftovers(claim.token);
    if (left.length > 0) {
      const problem = `mei restarted while ${claim.worker} was working on this card and could not stop the old run (process ${left.join(", ")}). The card stays held; stop those processes, then run mei reload to resume ${claim.worker}.`;
      dispatcher.remark(claim.cardId, problem);
      console.error(`#${claim.cardId}: ${problem}`);
      return undefined;
    }
    try {
      if (dispatcher.release(claim)) return undefined;
    } catch {}
    const settings = currentTeam().workers.find((candidate) => candidate.name === claim.worker);
    if (!settings) dispatcher.sendToAttention(claim, `mei restarted and ${claim.worker} is no longer a worker`);
    return settings;
  };
  return {
    start(name: string): { cardId: number; sessionId: string } {
      const settings = currentTeam().workers.find((candidate) => candidate.name === name);
      if (!settings) throw new Error(`No worker is named "${name}"`);
      if (running.has(name)) throw new Error(`${name} is already running`);
      if (settings.paused) throw new Error(`${name} is paused; run mei worker resume ${name} first`);
      const claim = dispatcher.assign(name, (card) => canTake(settings, card));
      running.add(name);
      begin(settings, claim, openings.work);
      return { cardId: claim.cardId, sessionId: claim.sessionId };
    },
    recover(): void {
      for (const claim of dispatcher.heldCards().filter(({ worker }) => !running.has(worker))) {
        running.add(claim.worker);
        void workerToContinue(claim)
          .catch((error) => console.error(`Worker ${claim.worker} on #${claim.cardId}: ${(error as Error).message}; the card stays held`))
          .then((settings) => (settings ? begin(settings, claim, openings.continue) : running.delete(claim.worker)));
      }
    },
  };
}
