import type { DatabaseSync } from "node:sqlite";

export type CardChange =
  | { type: "created"; column: string; title: string; description: string; tags: string[] }
  | { type: "tagged" | "untagged"; tags: string[] }
  | { type: "moved"; from: string; to: string }
  | { type: "claimed" }
  | { type: "finished"; from: string; to: string; summary: string };

export type HistoryEntry = { at: number; actor: string; change: CardChange };
export type Comment = { at: number; author: string; text: string };
export type NewCard = { title: string; description: string; tags: string[]; sessionId?: string };
export type CardContent = {
  id: number;
  title: string;
  description: string;
  tags: string[];
  sessionId: string | null;
  createdAt: number;
  comments: Comment[];
  history: HistoryEntry[];
};

export class Card {
  readonly id: number;
  private readonly db: DatabaseSync;

  private constructor(db: DatabaseSync, id: number) {
    this.db = db;
    this.id = id;
  }

  static create(db: DatabaseSync, { title, description, tags, sessionId }: NewCard): Card {
    const id = Number(db.prepare("INSERT INTO cards (title, description, session_id, created_at) VALUES (?, ?, ?, ?)")
      .run(title, description, sessionId ?? null, Date.now()).lastInsertRowid);
    const card = new Card(db, id);
    card.addTags(tags);
    return card;
  }

  static find(db: DatabaseSync, id: number): Card {
    if (!db.prepare("SELECT 1 FROM cards WHERE id = ?").get(id)) throw new Error(`No card is numbered ${id}`);
    return new Card(db, id);
  }

  get title(): string {
    return String(this.db.prepare("SELECT title FROM cards WHERE id = ?").get(this.id)?.title);
  }

  get tags(): string[] {
    return this.db.prepare("SELECT tag FROM card_tags WHERE card_id = ? ORDER BY tag").all(this.id).map(({ tag }) => String(tag));
  }

  content(): CardContent {
    const { title, description, sessionId, createdAt } = this.db.prepare(
      "SELECT title, description, session_id AS sessionId, created_at AS createdAt FROM cards WHERE id = ?",
    ).get(this.id) as { title: string; description: string; sessionId: string | null; createdAt: number };
    const history = this.db.prepare("SELECT at, actor, change FROM card_history WHERE card_id = ? ORDER BY id").all(this.id)
      .map(({ at, actor, change }) => ({ at, actor, change: JSON.parse(String(change)) }) as HistoryEntry);
    const comments = this.db.prepare("SELECT at, author, text FROM card_comments WHERE card_id = ? ORDER BY id").all(this.id) as Comment[];
    return { id: this.id, title, description, tags: this.tags, sessionId, createdAt, comments, history };
  }

  comment(author: string, text: string): void {
    this.db.prepare("INSERT INTO card_comments (card_id, at, author, text) VALUES (?, ?, ?, ?)").run(this.id, Date.now(), author, text);
  }

  tag(actor: string, tags: string[]): void {
    const added = this.addTags(tags.filter((tag) => !this.tags.includes(tag)));
    if (added.length === 0) throw new Error(`#${this.id} already has ${tags.join(", ")}`);
    this.record(actor, { type: "tagged", tags: added });
  }

  untag(actor: string, tags: string[]): void {
    const current = this.tags;
    const removed = [...new Set(tags)].filter((tag) => current.includes(tag)).sort();
    if (removed.length === 0) throw new Error(`#${this.id} has none of ${tags.join(", ")}`);
    for (const tag of removed) this.db.prepare("DELETE FROM card_tags WHERE card_id = ? AND tag = ?").run(this.id, tag);
    this.record(actor, { type: "untagged", tags: removed });
  }

  handOff(worker: string, from: string, to: string, summary: string): void {
    this.record(worker, { type: "finished", from, to, summary });
  }

  record(actor: string, change: CardChange): void {
    this.db.prepare("INSERT INTO card_history (card_id, at, actor, change) VALUES (?, ?, ?, ?)")
      .run(this.id, Date.now(), actor, JSON.stringify(change));
  }

  private addTags(tags: string[]): string[] {
    const added = [...new Set(tags)].sort();
    for (const tag of added) this.db.prepare("INSERT INTO card_tags (card_id, tag) VALUES (?, ?)").run(this.id, tag);
    return added;
  }
}
