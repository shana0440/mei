import { join } from "node:path";
import type { Board, BoardSettings, Card, Column, Turn } from "./board.ts";
import { canTake } from "./jobs.ts";
import type { Team, Worker } from "./jobs.ts";
import { home, logsDir, workerSessionsDir } from "./paths.ts";
import { run } from "./runner.ts";

type Brief = { card: Card; columns: Column[]; waitingForUser: string; logFile: string };

class CardWorker {
  private readonly settings: Worker;
  private readonly turn: Turn;
  private readonly timeoutMinutes: number;

  constructor(settings: Worker, turn: Turn, timeoutMinutes: number) {
    this.settings = settings;
    this.turn = turn;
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
      sessionId: this.turn.sessionId,
      sessionDir: workerSessionsDir,
      model: this.settings.model,
      contextFiles: false,
      appendSystemPrompt: `You are ${this.settings.name}, doing the ${this.settings.job} job on card #${card.id}.
Comment anything the next person needs, such as a worktree path, with mei board comment ${card.id} "...".
End your turn with mei board finish ${card.id} --to <column> --summary "...", even if you are blocked; the summary tells whoever comes next what you did and what remains. To ask the user something, comment the question and finish to ${waitingForUser}.

${this.settings.instructions}`,
      env: { MEI_HOME: home, MEI_WORKER_TURN: this.turn.token },
      logFile,
      timeoutMinutes: this.timeoutMinutes,
    });
    return error;
  }
}

async function takeTurn(board: Board, worker: CardWorker, turn: Turn, limits: BoardSettings): Promise<void> {
  const atRunLimit = () => board.runsOn(turn.cardId) >= limits.maxRunsPerCard;
  const runOnce = async (runAgent: (brief: Brief) => Promise<string>): Promise<string | undefined> => {
    const runId = board.startRun(turn);
    const { columns, waitingForUser } = board.settings;
    const brief = { card: board.card(turn.cardId), columns, waitingForUser, logFile: join(logsDir, `worker-${runId}.jsonl`) };
    const error = await runAgent(brief).catch((thrown: Error) => thrown.message);
    let failure: string;
    try {
      if (board.applyFinish(turn.token)) return undefined;
      failure = error ? `${error}; the run ended without a valid finish` : "The run ended without a valid finish";
    } catch (invalid) {
      failure = `The recorded finish is no longer valid: ${(invalid as Error).message}`;
    }
    board.failRun(runId, failure);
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
  if (failure) board.sendToAttention(turn.token, failure);
}

export function startTurns(board: Board, currentTeam: () => Team) {
  const running = new Set<string>();
  return {
    start(name: string): { cardId: number; sessionId: string } {
      const settings = currentTeam().workers.find((candidate) => candidate.name === name);
      if (!settings) throw new Error(`No worker is named "${name}"`);
      if (running.has(name)) throw new Error(`${name} is already running`);
      if (settings.paused) throw new Error(`${name} is paused; run mei worker resume ${name} first`);
      const limits = board.settings;
      const turn = board.assign(name, (card) => canTake(settings, card));
      running.add(name);
      void takeTurn(board, new CardWorker(settings, turn, limits.runTimeoutMinutes), turn, limits)
        .catch((error) => console.error(`Worker ${name} on #${turn.cardId}: ${(error as Error).message}; the card stays held`))
        .finally(() => running.delete(name));
      return { cardId: turn.cardId, sessionId: turn.sessionId };
    },
  };
}
