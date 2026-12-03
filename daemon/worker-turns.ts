import { join } from "node:path";
import type { Board, BoardSettings, Column } from "./board.ts";
import type { CardDetails, Claim, Dispatcher } from "./dispatcher.ts";
import { canTake } from "./jobs.ts";
import type { Team, Worker } from "./jobs.ts";
import { home, logsDir, workerSessionsDir } from "./paths.ts";
import { run } from "./runner.ts";

type Brief = { card: CardDetails; columns: Column[]; waitingForUser: string; logFile: string };

class CardWorker {
  private readonly settings: Worker;
  private readonly claim: Claim;
  private readonly timeoutMinutes: number;

  constructor(settings: Worker, claim: Claim, timeoutMinutes: number) {
    this.settings = settings;
    this.claim = claim;
    this.timeoutMinutes = timeoutMinutes;
  }

  work(brief: Brief): Promise<string> {
    return this.run("Take this card through one turn.", brief);
  }

  resume(failure: string, brief: Brief): Promise<string> {
    return this.run(`${failure}. Finish this card now with mei board finish.`, brief);
  }

  private async run(opening: string, { card, columns, waitingForUser, logFile }: Brief): Promise<string> {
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
      env: { MEI_HOME: home, MEI_WORKER_TURN: this.claim.token },
      logFile,
      timeoutMinutes: this.timeoutMinutes,
    });
    return error;
  }
}

async function takeTurn(dispatcher: Dispatcher, board: Board, worker: CardWorker, claim: Claim, limits: BoardSettings): Promise<void> {
  const atRunLimit = () => dispatcher.runsOn(claim.cardId) >= limits.maxRunsPerCard;
  const runOnce = async (runAgent: (brief: Brief) => Promise<string>): Promise<string | undefined> => {
    const runId = dispatcher.startRun(claim);
    const { columns, waitingForUser } = board.settings;
    const brief = { card: dispatcher.card(claim.cardId), columns, waitingForUser, logFile: join(logsDir, `worker-${runId}.jsonl`) };
    const error = await runAgent(brief).catch((thrown: Error) => thrown.message);
    let failure: string;
    try {
      if (dispatcher.release(claim)) return undefined;
      failure = error ? `${error}; the run ended without a valid finish` : "The run ended without a valid finish";
    } catch (invalid) {
      failure = `The recorded finish is no longer valid: ${(invalid as Error).message}`;
    }
    dispatcher.failRun(runId, failure);
    return failure;
  };

  let failure = atRunLimit() ? "The card reached max_runs_per_card" : await runOnce((brief) => worker.work(brief));
  for (let resumes = 0; failure && resumes < limits.correctiveResumes; resumes++) {
    if (atRunLimit()) {
      failure = `${failure}; the card reached max_runs_per_card`;
      break;
    }
    const previous = failure;
    failure = await runOnce((brief) => worker.resume(previous, brief));
  }
  if (failure) dispatcher.sendToAttention(claim, failure);
}

export function startTurns(dispatcher: Dispatcher, board: Board, currentTeam: () => Team) {
  const running = new Set<string>();
  return {
    start(name: string): { cardId: number; sessionId: string } {
      const settings = currentTeam().workers.find((candidate) => candidate.name === name);
      if (!settings) throw new Error(`No worker is named "${name}"`);
      if (running.has(name)) throw new Error(`${name} is already running`);
      if (settings.paused) throw new Error(`${name} is paused; run mei worker resume ${name} first`);
      const limits = board.settings;
      const claim = dispatcher.assign(name, (card) => canTake(settings, card));
      running.add(name);
      void takeTurn(dispatcher, board, new CardWorker(settings, claim, limits.runTimeoutMinutes), claim, limits)
        .catch((error) => console.error(`Worker ${name} on #${claim.cardId}: ${(error as Error).message}; the card stays held`))
        .finally(() => running.delete(name));
      return { cardId: claim.cardId, sessionId: claim.sessionId };
    },
  };
}
