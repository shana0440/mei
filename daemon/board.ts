import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { parse } from "smol-toml";
import { z } from "zod";

export const missingOr = (message: string) => ({ error: ({ input }: { input: unknown }) => (input === undefined ? "is missing" : message) });
export const text = z.string(missingOr("must be a string"));

const column = z.strictObject({
  description: text,
  moves_to: z.array(text, { error: "must be a list of column names" }).default([]),
  notify: z.boolean(missingOr("must be true or false")).default(false),
}, missingOr("must be written as a table"));

const attentionName = "ATTENTION";

const boardFile = z.strictObject({
  max_runs_per_card: z.number().int().positive().default(20),
  corrective_resumes: z.number().int().nonnegative().default(1),
  run_timeout_minutes: z.number().positive().finite().default(120),
  columns: z.record(z.string(), column, missingOr("must be written as [columns.<name>]")),
}).superRefine(({ columns }, ctx) => {
  const names = Object.keys(columns);
  if (names.length === 0) ctx.addIssue({ code: "custom", path: ["columns"], message: "define at least one column as [columns.<name>]" });
  if (names.includes(attentionName)) {
    ctx.addIssue({ code: "custom", path: ["columns", attentionName], message: "is mei's own column for cards waiting on the user; remove it from the board" });
  }
  names.push(attentionName);
  for (const [name, { moves_to }] of Object.entries(columns)) {
    for (const target of moves_to.filter((target) => !names.includes(target))) {
      ctx.addIssue({ code: "custom", path: ["columns", name, "moves_to"], message: `"${target}" is not a column` });
    }
  }
}).transform(({ max_runs_per_card, corrective_resumes, run_timeout_minutes, columns }) => ({
  maxRunsPerCard: max_runs_per_card,
  correctiveResumes: corrective_resumes,
  runTimeoutMinutes: run_timeout_minutes,
  columns: [
    ...Object.entries(columns).map(([name, { description, moves_to, notify }]): Column => ({
      name,
      description,
      movesTo: moves_to,
      notify,
    })),
    attention,
  ],
}));

export type Column = { name: string; description: string; movesTo: string[]; notify: boolean };
export type BoardSettings = z.output<typeof boardFile>;

export const attention: Column = {
  name: attentionName,
  description: "A worker needs the user, or its turn went wrong; the user decides what happens next.",
  movesTo: [],
  notify: true,
};

export type ColumnRules = Column & { workersTakeFrom: boolean };

/** A worker takes a card by moving it, so it can take from a column that moves to exactly one other. */
export function workersCanTakeFrom(column: Column): boolean {
  return column.name !== attentionName && column.movesTo.length === 1;
}

export function loadToml<Schema extends z.ZodType>(path: string, schema: Schema): z.output<Schema> {
  return parseToml(path, readFileSync(path, "utf8"), schema);
}

export function parseToml<Schema extends z.ZodType>(path: string, text: string, schema: Schema): z.output<Schema> {
  let data: unknown;
  try {
    data = parse(text);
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

export function loadBoard(path: string): BoardSettings {
  return loadToml(path, boardFile);
}

export type Move = { from: string; to: string };

export class Board {
  private readonly db: DatabaseSync;
  settings: BoardSettings;

  constructor(db: DatabaseSync, settings: BoardSettings) {
    this.db = db;
    this.settings = settings;
  }

  checkFits(settings: BoardSettings, path: string): void {
    const names = settings.columns.map((column) => column.name);
    const stranded = this.placements().filter(({ column }) => !names.includes(column));
    if (stranded.length === 0) return;
    throw new Error(stranded.map(({ cardId, column }) => `${path}: column "${column}" is gone but card #${cardId} is in it`).join("\n"));
  }

  placements(): { cardId: number; column: string }[] {
    return this.db.prepare("SELECT card_id AS cardId, column_name AS column FROM card_columns ORDER BY card_id").all() as
      { cardId: number; column: string }[];
  }

  columnOf(cardId: number): string {
    const row = this.db.prepare("SELECT column_name AS column FROM card_columns WHERE card_id = ?").get(cardId);
    if (!row) throw new Error(`#${cardId} is not on the board`);
    return String(row.column);
  }

  column(name: string): Column {
    const column = this.settings.columns.find((candidate) => candidate.name === name);
    if (!column) throw new Error(`"${name}" is not a column; the columns are ${this.settings.columns.map((column) => column.name).join(", ")}`);
    return column;
  }

  put(cardId: number, column: string): Move | undefined {
    const to = this.column(column).name;
    const placed = this.db.prepare("SELECT column_name AS column FROM card_columns WHERE card_id = ?").get(cardId);
    if (!placed) {
      this.db.prepare("INSERT INTO card_columns (card_id, column_name) VALUES (?, ?)").run(cardId, to);
      return undefined;
    }
    const from = String(placed.column);
    if (from === to) throw new Error(`#${cardId} is already in ${to}`);
    this.db.prepare("UPDATE card_columns SET column_name = ? WHERE card_id = ?").run(to, cardId);
    return { from, to };
  }

  movesFrom(from: string): string[] {
    return [...new Set([...this.column(from).movesTo, attention.name])];
  }

  checkMove(cardId: number, to: string): Move {
    const from = this.columnOf(cardId);
    const allowed = this.movesFrom(from);
    if (!allowed.includes(to)) throw new Error(`#${cardId} can't move from ${from} to ${to}; it can move to ${allowed.join(", ")}`);
    return { from, to };
  }

  move(cardId: number, to: string): Move {
    const move = this.checkMove(cardId, to);
    this.db.prepare("UPDATE card_columns SET column_name = ? WHERE card_id = ?").run(to, cardId);
    return move;
  }
}
