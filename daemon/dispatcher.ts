import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Board, Column } from "./board.ts";
import { Card } from "./card.ts";
import type { CardContent, NewCard } from "./card.ts";
import { inTransaction } from "./db.ts";

export type CardSummary = { id: number; title: string; column: string; tags: string[]; holder: string | null };
export type CardDetails = CardContent & CardSummary;
export type ColumnListing = Column & { cards: CardSummary[] };
export type CardRequest = NewCard & { column?: string };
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

export class Dispatcher {
  private readonly db: DatabaseSync;
  private readonly board: Board;

  constructor(db: DatabaseSync, board: Board) {
    this.db = db;
    this.board = board;
  }

  listCards(): CardSummary[] {
    return this.board.placements().map(({ cardId }) => this.summary(cardId));
  }

  listColumns(): ColumnListing[] {
    const cards = this.listCards();
    return this.board.settings.columns.map((column) => ({ ...column, cards: cards.filter((card) => card.column === column.name) }));
  }

  card(id: number): CardDetails {
    return { ...Card.find(this.db, id).content(), ...this.summary(id) };
  }

  create({ column, ...fields }: CardRequest, actor: string): number {
    const to = this.board.column(column ?? this.board.settings.columns[0].name).name;
    return inTransaction(this.db, () => {
      const card = Card.create(this.db, fields);
      this.board.put(card.id, to);
      card.record(actor, { type: "created", column: to, title: fields.title, description: fields.description, tags: card.tags });
      return card.id;
    });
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
  }

  assign(worker: string, canTake: (card: CardSummary) => boolean): Claim {
    return inTransaction(this.db, () => {
      const held = this.db.prepare("SELECT card_id AS cardId FROM claims WHERE worker = ? AND released_at IS NULL").get(worker);
      if (held) throw new Error(`${worker} already holds #${held.cardId}`);
      const candidate = this.listCards().find(canTake);
      if (!candidate) throw new Error(`${worker} has no card they can take`);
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

  recordHandoff(cardId: number, token: string, to: string, summary: string): void {
    inTransaction(this.db, () => {
      this.actorFor(cardId, token);
      this.checkHandoff(cardId, to, summary);
      this.db.prepare("UPDATE claims SET handoff_to = ?, handoff_summary = ? WHERE token = ?").run(to, summary, token);
    });
  }

  release(claim: Claim): boolean {
    return inTransaction(this.db, () => {
      const { handoffTo, handoffSummary } = this.activeClaim(claim.token);
      if (handoffTo === null || handoffSummary === null) return false;
      this.checkHandoff(claim.cardId, handoffTo, handoffSummary);
      const { from, to } = this.board.move(claim.cardId, handoffTo);
      Card.find(this.db, claim.cardId).handOff(claim.worker, from, to, handoffSummary);
      this.end(claim);
      return true;
    });
  }

  sendToAttention(claim: Claim, reason: string): void {
    inTransaction(this.db, () => {
      this.activeClaim(claim.token);
      const card = Card.find(this.db, claim.cardId);
      card.comment("mei", `${claim.worker}'s turn ended: ${reason}`);
      const move = this.board.put(card.id, this.board.settings.attention);
      if (move) card.record("mei", { type: "moved", ...move });
      this.end(claim);
    });
  }

  activeClaims(): Claim[] {
    return this.db.prepare(`${selectClaim} WHERE released_at IS NULL ORDER BY id`).all() as Claim[];
  }

  commentAsMei(cardId: number, text: string): void {
    Card.find(this.db, cardId).comment("mei", text);
  }

  runsOn(cardId: number): number {
    const { count } = this.db.prepare(`SELECT COUNT(*) AS count FROM claim_runs r
      JOIN claims c ON c.id = r.claim_id WHERE c.card_id = ?`).get(cardId) as { count: number };
    return count;
  }

  startRun(claim: Claim): number {
    return Number(this.db.prepare("INSERT INTO claim_runs (claim_id, started_at) VALUES (?, ?)").run(claim.id, Date.now()).lastInsertRowid);
  }

  failRun(runId: number, reason: string): void {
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
    return { id: card.id, title: card.title, column: this.board.columnOf(card.id), tags: card.tags, holder: this.holderOf(card.id) };
  }

  private end(claim: Claim): void {
    this.db.prepare("UPDATE claims SET released_at = ? WHERE id = ?").run(Date.now(), claim.id);
  }
}
