import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { attention } from "./board.ts";
import type { Board, Column } from "./board.ts";
import { Card } from "./card.ts";
import type { CardContent, NewCard } from "./card.ts";
import { stopLeftovers, Worker } from "./card-worker.ts";
import type { Brief, Interruption, RunEnd } from "./card-worker.ts";
import { inTransaction } from "./db.ts";
import { canTake, matchesWork } from "./jobs.ts";
import type { Team, WorkerSettings } from "./jobs.ts";
import { logsDir } from "./paths.ts";

export type CardSummary = { id: number; title: string; column: string; tags: string[]; holder: string | null; suitableWorkers?: string[] };
export type WorkerTurn = { worker: string; sessionId: string };
export type CardDetails = CardContent & CardSummary & { turns: WorkerTurn[] };
export type ColumnListing = Column & { cards: CardSummary[] };
export type CardRequest = NewCard & { column?: string };
export type Delegation =
  | { action: "handle_directly"; reason: "no_matching_worker" | "workers_paused" }
  | { action: "delegated"; id: number; workers: string[] };
export type CardEdit =
  | { action: "comment"; id: number; text: string }
  | { action: "tag" | "untag"; id: number; tags: string[] }
  | { action: "move"; id: number; column: string };
export type Claim = {
  id: number;
  cardId: number;
  worker: string;
  sessionId: string;
  token: string;
  handoffTo: string | null;
  handoffSummary: string | null;
};

const selectClaim = `SELECT id, card_id AS cardId, worker, session_id AS sessionId, token,
  handoff_to AS handoffTo, handoff_summary AS handoffSummary FROM claims`;

type NextRun = (brief: Brief) => Promise<RunEnd>;

type Report = (card: CardDetails, summary: string, takenFrom: string) => void;

function takenFrom({ column, history }: CardDetails): string {
  const claimed = history.findLastIndex(({ change }) => change.type === "claimed");
  const taken = history.slice(claimed).map(({ change }) => change).find((change) => change.type === "moved");
  return taken?.from ?? column;
}

function logStillHeld(claim: Claim) {
  return (error: Error) => console.error(`Worker ${claim.worker} on #${claim.cardId}: ${error.message}; the card stays held`);
}

export class Dispatcher {
  private readonly db: DatabaseSync;
  private readonly board: Board;
  private readonly workers = new Map<string, Worker>();
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly removed = new Set<string>();
  private readonly report: Report;

  constructor(db: DatabaseSync, board: Board, report: Report) {
    this.db = db;
    this.board = board;
    this.report = report;
  }

  listCards(): CardSummary[] {
    return this.board.placements().map(({ cardId }) => this.summary(cardId));
  }

  listColumns(): ColumnListing[] {
    const cards = this.listCards();
    return this.board.settings.columns.map((column) => ({ ...column, cards: cards.filter((card) => card.column === column.name) }));
  }

  card(id: number): CardDetails {
    const turns = this.db.prepare("SELECT worker, session_id AS sessionId FROM claims WHERE card_id = ? ORDER BY id").all(id) as WorkerTurn[];
    return { ...Card.find(this.db, id).content(), ...this.summary(id), turns };
  }

  delegate(team: Team, card: CardRequest, suitableWorkers: string[]): Delegation {
    const column = this.board.column(card.column ?? this.board.settings.columns[0].name).name;
    const matching = team.workers.filter((worker) => suitableWorkers.includes(worker.name) && matchesWork(worker, { column, tags: card.tags }));
    const workers = matching.filter((worker) => !worker.paused).map((worker) => worker.name);
    if (workers.length === 0) {
      return { action: "handle_directly", reason: matching.length === 0 ? "no_matching_worker" : "workers_paused" };
    }
    return { action: "delegated", id: this.create(card, "user", workers), workers };
  }

  create({ column, ...fields }: CardRequest, actor: string, suitableWorkers?: string[]): number {
    const to = this.board.column(column ?? this.board.settings.columns[0].name).name;
    const id = inTransaction(this.db, () => {
      const card = Card.create(this.db, fields);
      this.board.put(card.id, to);
      if (suitableWorkers !== undefined) {
        this.db.prepare("INSERT INTO card_routes (card_id, column_name, workers) VALUES (?, ?, ?)")
          .run(card.id, to, JSON.stringify(suitableWorkers));
      }
      card.record(actor, { type: "created", column: to, title: fields.title, description: fields.description, tags: card.tags });
      return card.id;
    });
    this.dispatch();
    return id;
  }

  edit(edit: CardEdit, token?: string): void {
    inTransaction(this.db, () => {
      const actor = this.actorFor(edit.id, token);
      const card = Card.find(this.db, edit.id);
      switch (edit.action) {
        case "comment":
          return card.comment(actor, edit.text);
        case "tag":
          return card.tag(actor, edit.tags);
        case "untag":
          return card.untag(actor, edit.tags);
        case "move": {
          const holder = this.holderOf(card.id);
          if (holder !== null) throw new Error(`#${card.id} is held by ${holder}; it can't be moved until they finish`);
          const move = this.board.put(card.id, edit.column);
          if (move) card.record(actor, { type: "moved", ...move });
        }
      }
    });
    this.dispatch();
  }

  updateWorkers(team: Team): void {
    for (const settings of team.workers) {
      const worker = this.workers.get(settings.name);
      if (worker) worker.settings = settings;
      else this.workers.set(settings.name, new Worker(settings));
      this.removed.delete(settings.name);
    }
    const holders = this.activeClaims().map((claim) => claim.worker);
    for (const [name, worker] of this.workers) {
      if (team.workers.some((settings) => settings.name === name)) continue;
      if (worker.running || holders.includes(name)) this.removed.add(name);
      else this.workers.delete(name);
    }
    this.dispatch();
  }

  recover(): void {
    for (const claim of this.activeClaims()) {
      if (this.workers.get(claim.worker)?.running || this.recovering.has(claim.worker)) continue;
      const recovery = this.resumeAfterRestart(claim)
        .catch(logStillHeld(claim))
        .finally(() => {
          this.recovering.delete(claim.worker);
          this.dispatch();
        });
      this.recovering.set(claim.worker, recovery);
    }
  }

  private dispatch(): void {
    const holders = new Set(this.activeClaims().map((claim) => claim.worker));
    for (const [name, worker] of this.workers) {
      if (worker.running || holders.has(name) || this.recovering.has(name) || this.removed.has(name)) continue;
      try {
        const claim = this.claim(worker.settings);
        if (!claim) continue;
        const card = this.card(claim.cardId);
        this.supervise(worker, claim, (brief) => worker.work(brief, card, this.board.settings.columns, this.board.movesFrom(card.column)));
      } catch (error) {
        console.error(`Could not start ${name}: ${(error as Error).message}`);
      }
    }
  }

  async stop(name: string, how: Interruption): Promise<number> {
    await this.recovering.get(name);
    const worker = this.workers.get(name);
    const held = this.activeClaims().find((claim) => claim.worker === name);
    if (!worker) throw new Error(`No worker is named "${name}"`);
    if (!held) throw new Error(`${name} is not working on a card`);
    if (!worker.running) throw new Error(`${name} holds #${held.cardId} but is not running; mei board show ${held.cardId} says why, and mei reload tries to continue them`);
    await worker.interrupt(how);
    return held.cardId;
  }

  heldCard(token: string): { card: CardDetails; allowed: string[] } {
    const claim = this.activeClaim(token);
    const card = this.card(claim.cardId);
    return { card, allowed: this.board.movesFrom(card.column) };
  }

  recordHandoff(cardId: number, token: string, to: string, summary: string): void {
    inTransaction(this.db, () => {
      this.actorFor(cardId, token);
      this.checkHandoff(cardId, to, summary);
      this.db.prepare("UPDATE claims SET handoff_to = ?, handoff_summary = ? WHERE token = ?").run(to, summary, token);
    });
  }

  private supervise(worker: Worker, claim: Claim, first: NextRun): void {
    void this.superviseRuns(worker, claim, first)
      .catch(logStillHeld(claim))
      .finally(() => this.dispatch());
  }

  private async superviseRuns(worker: Worker, claim: Claim, first: NextRun): Promise<void> {
    const limits = this.board.settings;
    let next = first;
    let failure: string | undefined;
    let resumesLeft = limits.correctiveResumes;
    for (;;) {
      if (this.runsOn(claim.cardId) >= limits.maxRunsPerCard) {
        failure = failure ? `${failure}; the card reached max_runs_per_card` : "The card reached max_runs_per_card";
        break;
      }
      const runId = this.startRun(claim);
      const { error, interruption } = await next({
        claim,
        logFile: join(logsDir, `worker-${runId}.jsonl`),
        timeoutMinutes: limits.runTimeoutMinutes,
      });
      if (interruption === "kill") {
        failure = `${claim.worker} was stopped with mei worker stop --kill`;
        this.failRun(runId, failure);
        break;
      }
      try {
        if (this.release(claim)) return;
        failure = error ? `${error}; the run ended without a valid finish` : "The run ended without a valid finish";
      } catch (invalid) {
        failure = `The recorded finish is no longer valid: ${(invalid as Error).message}`;
      }
      this.failRun(runId, failure);
      if (interruption === "stop") {
        next = (brief) => worker.stopped(brief);
        resumesLeft = 0;
        continue;
      }
      if (resumesLeft === 0) break;
      resumesLeft--;
      const reason = failure;
      next = (brief) => worker.finishNow(brief, reason);
    }
    this.sendToAttention(claim, failure);
  }

  private async resumeAfterRestart(claim: Claim): Promise<void> {
    const left = await stopLeftovers(claim);
    if (left.length > 0) {
      const problem = `mei restarted while ${claim.worker} was working on this card and could not stop the old run (process ${left.join(", ")}). The card stays held; stop those processes, then run mei reload to resume ${claim.worker}.`;
      Card.find(this.db, claim.cardId).comment("mei", problem);
      console.error(`#${claim.cardId}: ${problem}`);
      return;
    }
    let rejected: string | undefined;
    try {
      if (this.release(claim)) return;
    } catch (invalid) {
      rejected = `The finish you recorded before mei restarted is no longer valid: ${(invalid as Error).message}`;
    }
    const worker = this.workers.get(claim.worker);
    if (!worker) return this.sendToAttention(claim, `mei restarted and ${claim.worker} is no longer a worker`);
    this.supervise(worker, claim, (brief) => (rejected ? worker.finishNow(brief, rejected) : worker.continue(brief)));
  }

  private claim(settings: WorkerSettings): Claim | undefined {
    const worker = settings.name;
    return inTransaction(this.db, () => {
      const candidate = this.listCards().find((card) => canTake(settings, card));
      if (!candidate) return undefined;
      const { movesTo } = this.board.column(candidate.column);
      if (movesTo.length !== 1) throw new Error(`${candidate.column} must move to exactly one column to take a card`);
      const card = Card.find(this.db, candidate.id);
      const move = this.board.move(card.id, movesTo[0]);
      card.record(worker, { type: "claimed" });
      card.record(worker, { type: "moved", ...move });
      const sessionId = randomUUID();
      const token = randomUUID();
      const id = Number(this.db.prepare("INSERT INTO claims (card_id, worker, session_id, token) VALUES (?, ?, ?, ?)")
        .run(card.id, worker, sessionId, token).lastInsertRowid);
      return { id, cardId: card.id, worker, sessionId, token, handoffTo: null, handoffSummary: null };
    });
  }

  private release(claim: Claim): boolean {
    const summary = inTransaction(this.db, () => {
      const { handoffTo, handoffSummary } = this.activeClaim(claim.token);
      if (handoffTo === null || handoffSummary === null) return undefined;
      this.checkHandoff(claim.cardId, handoffTo, handoffSummary);
      const { from, to } = this.board.move(claim.cardId, handoffTo);
      Card.find(this.db, claim.cardId).handOff(claim.worker, from, to, handoffSummary);
      this.end(claim);
      return handoffSummary;
    });
    if (summary === undefined) return false;
    this.dropIfRemoved(claim.worker);
    this.notify(claim.cardId, `${claim.worker}: ${summary}`);
    return true;
  }

  private sendToAttention(claim: Claim, reason: string): void {
    const summary = `${claim.worker}'s turn ended: ${reason}`;
    inTransaction(this.db, () => {
      this.activeClaim(claim.token);
      const card = Card.find(this.db, claim.cardId);
      card.comment("mei", summary);
      const move = this.board.put(card.id, attention.name);
      if (move) card.record("mei", { type: "moved", ...move });
      this.end(claim);
    });
    this.dropIfRemoved(claim.worker);
    this.notify(claim.cardId, summary);
  }

  private notify(cardId: number, summary: string): void {
    const card = this.card(cardId);
    if (this.board.column(card.column).notify) this.report(card, summary, takenFrom(card));
  }

  private dropIfRemoved(name: string): void {
    if (this.removed.delete(name)) this.workers.delete(name);
  }

  private activeClaims(): Claim[] {
    return this.db.prepare(`${selectClaim} WHERE released_at IS NULL ORDER BY id`).all() as Claim[];
  }

  private runsOn(cardId: number): number {
    const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM claim_runs r
      JOIN claims c ON c.id = r.claim_id WHERE c.card_id = ?`).get(cardId) as { count: number };
    return count;
  }

  private startRun(claim: Claim): number {
    return Number(this.db.prepare("INSERT INTO claim_runs (claim_id, started_at) VALUES (?, ?)").run(claim.id, Date.now()).lastInsertRowid);
  }

  private failRun(runId: number, reason: string): void {
    this.db.prepare("UPDATE claim_runs SET error = ? WHERE id = ?").run(reason, runId);
  }

  private actorFor(cardId: number, token?: string): string {
    if (token === undefined) return "user";
    const claim = this.activeClaim(token);
    if (claim.cardId !== cardId) throw new Error("A worker can only change the card it holds");
    return claim.worker;
  }

  private checkHandoff(cardId: number, to: string, summary: string): void {
    this.board.checkMove(cardId, to);
    if (!summary.trim()) throw new Error("A finish needs a non-empty summary for whoever comes next");
  }

  private activeClaim(token: string): Claim {
    const claim = this.db.prepare(`${selectClaim} WHERE token = ? AND released_at IS NULL`).get(token) as Claim | undefined;
    if (!claim) throw new Error("No active worker turn matches this command");
    return claim;
  }

  private holderOf(cardId: number): string | null {
    const claim = this.db.prepare("SELECT worker FROM claims WHERE card_id = ? AND released_at IS NULL").get(cardId);
    return claim ? String(claim.worker) : null;
  }

  private summary(cardId: number): CardSummary {
    const card = Card.find(this.db, cardId);
    const { tags } = card;
    const column = this.board.columnOf(card.id);
    const route = this.db.prepare("SELECT workers FROM card_routes WHERE card_id = ? AND column_name = ?")
      .get(card.id, column) as { workers: string } | undefined;
    return {
      id: card.id, title: card.title, column, tags, holder: this.holderOf(card.id),
      ...(route ? { suitableWorkers: JSON.parse(route.workers) as string[] } : {}),
    };
  }

  private end(claim: Claim): void {
    this.db.prepare("UPDATE claims SET released_at = ? WHERE id = ?").run(Date.now(), claim.id);
  }
}
