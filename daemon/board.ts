import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { z } from "zod";

const missingOr = (message: string) => ({ error: ({ input }: { input: unknown }) => (input === undefined ? "is missing" : message) });
const text = z.string(missingOr("must be a string"));

const column = z.strictObject({
  description: text,
  moves_to: z.array(text, { error: "must be a list of column names" }).default([]),
  notify: z.boolean({ error: "must be true or false" }).default(false),
}, missingOr("must be written as a table"));

const boardFile = z.strictObject({
  attention: text,
  waiting_for_user: text,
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
}).transform(({ attention, waiting_for_user, columns }) => ({
  attention,
  waitingForUser: waiting_for_user,
  columns: Object.entries(columns).map(([name, { description, moves_to, notify }]) => ({
    name,
    description,
    movesTo: moves_to,
    notify,
  })),
}));

export type Board = z.output<typeof boardFile>;
export type Column = Board["columns"][number];

export function loadBoard(path: string): Board {
  let data: unknown;
  try {
    data = parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`);
  }
  const result = boardFile.safeParse(data);
  if (result.success) return result.data;
  throw new Error(result.error.issues.map((issue) => {
    const where = issue.path.join(".");
    if (issue.code === "unrecognized_keys") return `${path}: ${where && `${where}: `}unknown key ${issue.keys.join(", ")}`;
    return `${path}: ${where} ${issue.message}`;
  }).join("\n"));
}
