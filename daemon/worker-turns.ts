import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { applyFinish, claimCard, getCard, listBoard, sendToAttention } from "./board.ts";
import type { Board, Turn } from "./board.ts";
import { canTake } from "./jobs.ts";
import type { Team, Worker } from "./jobs.ts";
import { home, logsDir, workerSessionsDir } from "./paths.ts";
import { run } from "./runner.ts";

type Current = () => { board: Board; team: Team };

class CardWorker {
  private turn: Turn | undefined;
  private readonly db: DatabaseSync;
  private readonly current: Current;
  private readonly worker: Worker;
  private readonly limits: Board;

  constructor(db: DatabaseSync, current: Current, worker: Worker, limits: Board) {
    this.db = db;
    this.current = current;
    this.worker = worker;
    this.limits = limits;
  }

  get name(): string {
    return this.worker.name;
  }

  private get held(): Turn {
    if (!this.turn) throw new Error(`${this.name} holds no card`);
    return this.turn;
  }

  pickCard(): Turn {
    const { board } = this.current();
    const cards = listBoard(this.db, board).flatMap((column) => column.cards);
    const held = cards.find((card) => card.holder === this.name);
    if (held) throw new Error(`${this.name} already holds #${held.id}`);
    if (this.worker.paused) throw new Error(`${this.name} is paused; run mei worker resume ${this.name} first`);
    const card = cards.filter((card) => canTake(this.worker, card)).sort((a, b) => a.id - b.id)[0];
    if (!card) throw new Error(`${this.name} has no card it can take`);
    this.turn = claimCard(this.db, board, card.id, this.name, randomUUID(), randomUUID(), Date.now());
    return this.turn;
  }

  work(): Promise<string | undefined> {
    return this.runAndApplyFinish("Take this card through one turn.");
  }

  resume(failure: string): Promise<string | undefined> {
    return this.runAndApplyFinish(`${failure}. Finish this card now with mei board finish.`);
  }

  canRunAgain(): boolean {
    const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM worker_runs r
      JOIN worker_turns t ON t.id = r.turn_id WHERE t.card_id = ?`).get(this.held.cardId) as { count: number };
    return count < this.limits.maxRunsPerCard;
  }

  giveUp(failure: string): void {
    sendToAttention(this.db, this.current().board, this.held.token, failure, Date.now());
  }

  private instructions(cardId: number): string {
    const { board } = this.current();
    return `You are ${this.name}, doing the ${this.worker.job} job on card #${cardId}.
Comment anything the next person needs, such as a worktree path, with mei board comment ${cardId} "...".
End your turn with mei board finish ${cardId} --to <column> --summary "...", even if you are blocked; the summary tells whoever comes next what you did and what remains. To ask the user something, comment the question and finish to ${board.waitingForUser}.

${this.worker.instructions}`;
  }

  private prompt(opening: string): string {
    const card = getCard(this.db, this.held.cardId);
    const { columns } = this.current().board;
    const allowed = columns.find((column) => column.name === card.column)?.movesTo ?? [];
    return [
      opening,
      `Card and history (JSON):\n${JSON.stringify(card, null, 2)}`,
      `Board columns and descriptions (JSON):\n${JSON.stringify(columns, null, 2)}`,
      `You may finish to: ${allowed.join(", ") || "no column; report the problem in a comment"}.`,
    ].join("\n\n");
  }

  private async runAndApplyFinish(opening: string): Promise<string | undefined> {
    const turn = this.held;
    const runId = Number(this.db.prepare("INSERT INTO worker_runs (turn_id, started_at) VALUES (?, ?)")
      .run(turn.id, Date.now()).lastInsertRowid);
    let error = "";
    try {
      ({ error } = await run({
        prompt: this.prompt(opening),
        cwd: home,
        sessionId: turn.sessionId,
        sessionDir: workerSessionsDir,
        model: this.worker.model,
        contextFiles: false,
        appendSystemPrompt: this.instructions(turn.cardId),
        env: { MEI_HOME: home, MEI_WORKER_TURN: turn.token },
        logFile: join(logsDir, `worker-${runId}.jsonl`),
        timeoutMinutes: this.limits.runTimeoutMinutes,
      }));
    } catch (failure) {
      error = (failure as Error).message;
    }
    let failure: string;
    try {
      if (applyFinish(this.db, this.current().board, turn.token, Date.now())) return undefined;
      failure = error ? `${error}; the run ended without a valid finish` : "The run ended without a valid finish";
    } catch (invalid) {
      failure = `The recorded finish is no longer valid: ${(invalid as Error).message}`;
    }
    this.db.prepare("UPDATE worker_runs SET error = ? WHERE id = ?").run(failure, runId);
    return failure;
  }
}

async function takeTurn(worker: CardWorker, correctiveResumes: number): Promise<void> {
  let failure = worker.canRunAgain() ? await worker.work() : "The card reached max_runs_per_card";
  for (let resumes = 0; failure && resumes < correctiveResumes; resumes++) {
    if (!worker.canRunAgain()) {
      failure = `${failure}; the card reached max_runs_per_card`;
      break;
    }
    failure = await worker.resume(failure);
  }
  if (failure) worker.giveUp(failure);
}

export function startTurns(db: DatabaseSync, current: Current) {
  const running = new Set<string>();
  return {
    start(name: string): { cardId: number; sessionId: string } {
      const { board, team } = current();
      const settings = team.workers.find((candidate) => candidate.name === name);
      if (!settings) throw new Error(`No worker is named "${name}"`);
      if (running.has(name)) throw new Error(`${name} is already running`);
      const worker = new CardWorker(db, current, settings, board);
      const { cardId, sessionId } = worker.pickCard();
      running.add(name);
      void takeTurn(worker, board.correctiveResumes)
        .catch((error) => console.error(`Worker ${name} on #${cardId}: ${(error as Error).message}; the card stays held`))
        .finally(() => running.delete(name));
      return { cardId, sessionId };
    },
  };
}
