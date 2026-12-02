import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { parse } from "smol-toml";
import { z } from "zod";

export const missingOr = (message: string) => ({ error: ({ input }: { input: unknown }) => (input === undefined ? "is missing" : message) });
export const text = z.string(missingOr("must be a string"));

const column = z.strictObject({
  description: text,
  moves_to: z.array(text, { error: "must be a list of column names" }).default([]),
}, missingOr("must be written as a table"));

const boardFile = z.strictObject({
  attention: text,
  waiting_for_user: text,
  max_runs_per_card: z.number().int().positive().default(20),
  corrective_resumes: z.number().int().nonnegative().default(1),
  run_timeout_minutes: z.number().positive().finite().default(120),
  columns: z.record(z.string(), column, missingOr("must be written as [columns.<name>]")),
}).superRefine(({ attention, waiting_for_user, columns }, ctx) => {
  const names = Object.keys(columns);
  if (names.length === 0) ctx.addIssue({ code: "custom", path: ["columns"], message: "define at least one column as [columns.<name>]" });
  for (const [key, name] of Object.entries({ attention, waiting_for_user })) {
    if (!names.includes(name)) ctx.addIssue({ code: "custom", path: [key], message: `"${name}" is not a column` });
  }
  for (const [name, { moves_to }] of Object.entries(columns)) {
    for (const target of moves_to.filter((target) => !names.includes(target))) {
      ctx.addIssue({ code: "custom", path: ["columns", name, "moves_to"], message: `"${target}" is not a column` });
    }
  }
}).transform(({ attention, waiting_for_user, max_runs_per_card, corrective_resumes, run_timeout_minutes, columns }) => ({
  attention,
  waitingForUser: waiting_for_user,
  maxRunsPerCard: max_runs_per_card,
  correctiveResumes: corrective_resumes,
  runTimeoutMinutes: run_timeout_minutes,
  columns: Object.entries(columns).map(([name, { description, moves_to }]) => ({
    name,
    description,
    movesTo: moves_to,
  })),
}));

export type Board = z.output<typeof boardFile>;
export type Column = Board["columns"][number];

export function loadToml<Schema extends z.ZodType>(path: string, schema: Schema): z.output<Schema> {
  let data: unknown;
  try {
    data = parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`);
  }
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  throw new Error(result.error.issues.map((issue) => {
    const where = issue.path.join(".");
    if (issue.code === "unrecognized_keys") return `${path}: ${where && `${where}: `}unknown key ${issue.keys.join(", ")}`;
    return `${path}: ${where} ${issue.message}`;
  }).join("\n"));
}

export function loadBoard(path: string): Board {
  return loadToml(path, boardFile);
}

export type CardChange =
  | { type: "created"; column: string; title: string; description: string; tags: string[] }
  | { type: "commented"; text: string }
  | { type: "tagged" | "untagged"; tags: string[] }
  | { type: "moved"; from: string; to: string }
  | { type: "claimed" }
  | { type: "finished"; from: string; to: string; summary: string };

export type HistoryEntry = { at: number; actor: string; change: CardChange };
export type CardSummary = { id: number; title: string; column: string; tags: string[]; holder: string | null };
export type Card = CardSummary & { description: string; createdAt: number; history: HistoryEntry[] };
export type ColumnListing = Column & { cards: CardSummary[] };
export type NewCard = { title: string; description: string; tags: string[]; column?: string };
export type CardEdit =
  | { action: "comment"; id: number; text: string }
  | { action: "tag" | "untag"; id: number; tags: string[] }
  | { action: "move"; id: number; column: string };

function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function record(db: DatabaseSync, id: number, actor: string, change: CardChange, now: number): void {
  db.prepare("INSERT INTO card_history (card_id, at, actor, change) VALUES (?, ?, ?, ?)").run(id, now, actor, JSON.stringify(change));
}

function addTags(db: DatabaseSync, id: number, tags: string[]): string[] {
  const added = [...new Set(tags)].sort();
  for (const tag of added) db.prepare("INSERT INTO card_tags (card_id, tag) VALUES (?, ?)").run(id, tag);
  return added;
}

function columnNamed(board: Board, name: string): Column {
  const column = board.columns.find((candidate) => candidate.name === name);
  if (!column) throw new Error(`"${name}" is not a column; the columns are ${board.columns.map((column) => column.name).join(", ")}`);
  return column;
}

function tagsOf(db: DatabaseSync, id: number): string[] {
  return db.prepare("SELECT tag FROM card_tags WHERE card_id = ? ORDER BY tag").all(id).map(({ tag }) => String(tag));
}

const selectCards = "SELECT id, title, column_name AS column, holder FROM cards";

function summaries(db: DatabaseSync, where: string, ...params: (string | number)[]): CardSummary[] {
  return db.prepare(`${selectCards} ${where}`).all(...params)
    .map((row) => ({ ...row, tags: tagsOf(db, Number(row.id)) }) as CardSummary);
}

export function addCard(db: DatabaseSync, board: Board, card: NewCard, actor: string, now: number): number {
  const column = columnNamed(board, card.column ?? board.columns[0].name).name;
  return inTransaction(db, () => {
    const id = Number(db.prepare("INSERT INTO cards (title, description, column_name, created_at) VALUES (?, ?, ?, ?)")
      .run(card.title, card.description, column, now).lastInsertRowid);
    const tags = addTags(db, id, card.tags);
    record(db, id, actor, { type: "created", column, title: card.title, description: card.description, tags }, now);
    return id;
  });
}

function existing(db: DatabaseSync, id: number): CardSummary {
  const [card] = summaries(db, "WHERE id = ?", id);
  if (!card) throw new Error(`No card is numbered ${id}`);
  return card;
}

function change(db: DatabaseSync, board: Board, card: CardSummary, edit: CardEdit): CardChange {
  switch (edit.action) {
    case "comment":
      return { type: "commented", text: edit.text };
    case "tag": {
      const tags = addTags(db, card.id, edit.tags.filter((tag) => !card.tags.includes(tag)));
      if (tags.length === 0) throw new Error(`#${card.id} already has ${edit.tags.join(", ")}`);
      return { type: "tagged", tags };
    }
    case "untag": {
      const tags = [...new Set(edit.tags)].filter((tag) => card.tags.includes(tag)).sort();
      if (tags.length === 0) throw new Error(`#${card.id} has none of ${edit.tags.join(", ")}`);
      for (const tag of tags) db.prepare("DELETE FROM card_tags WHERE card_id = ? AND tag = ?").run(card.id, tag);
      return { type: "untagged", tags };
    }
    case "move": {
      const to = columnNamed(board, edit.column).name;
      if (card.holder !== null) throw new Error(`#${card.id} is held by ${card.holder}; it can't be moved until they finish`);
      if (to === card.column) throw new Error(`#${card.id} is already in ${to}`);
      db.prepare("UPDATE cards SET column_name = ? WHERE id = ?").run(to, card.id);
      return { type: "moved", from: card.column, to };
    }
  }
}

export function editCard(db: DatabaseSync, board: Board, edit: CardEdit, actor: string, now: number): void {
  inTransaction(db, () => {
    const card = existing(db, edit.id);
    record(db, edit.id, actor, change(db, board, card, edit), now);
  });
}

export type Turn = {
  id: number;
  cardId: number;
  worker: string;
  sessionId: string;
  token: string;
  finishTo: string | null;
  finishSummary: string | null;
};

export function claimCard(db: DatabaseSync, board: Board, id: number, worker: string, sessionId: string, token: string, now: number): Turn {
  return inTransaction(db, () => {
    const card = existing(db, id);
    if (card.holder !== null) throw new Error(`#${id} is held by ${card.holder}`);
    const [held] = summaries(db, "WHERE holder = ?", worker);
    if (held) throw new Error(`${worker} already holds #${held.id}`);
    const { movesTo } = columnNamed(board, card.column);
    if (movesTo.length !== 1) throw new Error(`${card.column} must move to exactly one column to take a card`);
    const to = movesTo[0];
    db.prepare("UPDATE cards SET holder = ?, column_name = ? WHERE id = ?").run(worker, to, id);
    record(db, id, worker, { type: "claimed" }, now);
    record(db, id, worker, { type: "moved", from: card.column, to }, now);
    const turnId = Number(db.prepare("INSERT INTO worker_turns (card_id, worker, session_id, token) VALUES (?, ?, ?, ?)")
      .run(id, worker, sessionId, token).lastInsertRowid);
    return { id: turnId, cardId: id, worker, sessionId, token, finishTo: null, finishSummary: null };
  });
}

export function activeTurn(db: DatabaseSync, token: string): Turn {
  const turn = db.prepare(`SELECT id, card_id AS cardId, worker, session_id AS sessionId, token,
    finish_to AS finishTo, finish_summary AS finishSummary FROM worker_turns WHERE token = ? AND finished_at IS NULL`).get(token) as Turn | undefined;
  if (!turn) throw new Error("No active worker turn matches this command");
  return turn;
}

export function cardActor(db: DatabaseSync, id: number, token?: string): string {
  if (token === undefined) return "user";
  const turn = activeTurn(db, token);
  if (turn.cardId !== id || existing(db, id).holder !== turn.worker) throw new Error("A worker can only change the card it holds");
  return turn.worker;
}

function checkFinish(board: Board, card: CardSummary, to: string, summary: string): void {
  const { movesTo } = columnNamed(board, card.column);
  if (!movesTo.includes(to)) {
    throw new Error(`#${card.id} can't move from ${card.column} to ${to}; it can move to ${movesTo.join(", ") || "no other column"}`);
  }
  if (!summary.trim()) throw new Error("A finish needs a non-empty summary for whoever comes next");
}

export function recordFinish(db: DatabaseSync, board: Board, id: number, token: string, to: string, summary: string): void {
  inTransaction(db, () => {
    cardActor(db, id, token);
    checkFinish(board, existing(db, id), to, summary);
    db.prepare("UPDATE worker_turns SET finish_to = ?, finish_summary = ? WHERE token = ? AND finished_at IS NULL").run(to, summary, token);
  });
}

export function applyFinish(db: DatabaseSync, board: Board, token: string, now: number): boolean {
  return inTransaction(db, () => {
    const turn = activeTurn(db, token);
    if (turn.finishTo === null || turn.finishSummary === null) return false;
    cardActor(db, turn.cardId, token);
    const card = existing(db, turn.cardId);
    checkFinish(board, card, turn.finishTo, turn.finishSummary);
    db.prepare("UPDATE cards SET column_name = ?, holder = NULL WHERE id = ?").run(turn.finishTo, card.id);
    record(db, card.id, turn.worker, { type: "finished", from: card.column, to: turn.finishTo, summary: turn.finishSummary }, now);
    db.prepare("UPDATE worker_turns SET finished_at = ? WHERE id = ?").run(now, turn.id);
    return true;
  });
}

export function sendToAttention(db: DatabaseSync, board: Board, token: string, reason: string, now: number): void {
  inTransaction(db, () => {
    const turn = activeTurn(db, token);
    cardActor(db, turn.cardId, token);
    const card = existing(db, turn.cardId);
    db.prepare("UPDATE cards SET column_name = ?, holder = NULL WHERE id = ?").run(board.attention, card.id);
    record(db, card.id, "mei", { type: "commented", text: `${turn.worker}'s turn ended: ${reason}` }, now);
    record(db, card.id, "mei", { type: "moved", from: card.column, to: board.attention }, now);
    db.prepare("UPDATE worker_turns SET finished_at = ? WHERE id = ?").run(now, turn.id);
  });
}

export function listBoard(db: DatabaseSync, board: Board): ColumnListing[] {
  return board.columns.map((column) => ({ ...column, cards: summaries(db, "WHERE column_name = ? ORDER BY id", column.name) }));
}

export function getCard(db: DatabaseSync, id: number): Card {
  const summary = existing(db, id);
  const { description, createdAt } = db.prepare("SELECT description, created_at AS createdAt FROM cards WHERE id = ?").get(id) as
    { description: string; createdAt: number };
  const history = db.prepare("SELECT at, actor, change FROM card_history WHERE card_id = ? ORDER BY id").all(id)
    .map(({ at, actor, change }) => ({ at, actor, change: JSON.parse(String(change)) }) as HistoryEntry);
  return { ...summary, description, createdAt, history };
}

export function checkCardsFit(db: DatabaseSync, board: Board, path: string): void {
  const names = board.columns.map((column) => column.name);
  const stranded = summaries(db, "ORDER BY id").filter((card) => !names.includes(card.column));
  if (stranded.length === 0) return;
  throw new Error(stranded.map((card) => `${path}: column "${card.column}" is gone but card #${card.id} is in it`).join("\n"));
}
