import checkbox from "@inquirer/checkbox";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { request, runCommand } from "./client.ts";
import { notebooksDir } from "./paths.ts";
import type { CardChange } from "./card.ts";
import type { CardDetails } from "./dispatcher.ts";
import type { MarkedCard, MarkedColumn } from "./jobs.ts";
import type { Lesson, Retro } from "./retro.ts";

const usage = `Usage:
  mei board [--json]
  mei board show <card> [--json]
  mei board tags [--json]
  mei board add "<title>" [--description <text>] [--tag <tag>]... [--column <column>]
  mei board comment <card> "<text>"
  mei board tag <card> <tag>...
  mei board untag <card> <tag>...
  mei board move <card> <column>
  mei board finish <card> --to <column> --summary "..."
  mei board retro <card>

A card is its number, like 12 or #12. A new card goes to the first column unless --column names another.
retro reads what happened to a card and the sub-cards its workers added, and proposes lessons for the next cards.`;

function cardId(text: string | undefined): number {
  const id = Number(text?.replace(/^#/, ""));
  if (!Number.isInteger(id) || id <= 0) throw new Error(usage);
  return id;
}

function line({ id, title, tags, holder, nobodyCanTake }: MarkedCard): string {
  const state = holder !== null ? `held by ${holder}` : nobodyCanTake ? "no worker can take it" : "";
  return [`  #${id}`, title, tags.join(", "), state].filter(Boolean).join("  ");
}

function printBoard(columns: MarkedColumn[]): void {
  for (const column of columns) {
    console.log(`${column.name}  ${column.description}`);
    for (const card of column.cards) console.log(line(card));
  }
}

function changed(change: CardChange): string {
  switch (change.type) {
    case "created":
      return `created in ${change.column}${change.tags.length ? ` with tags ${change.tags.join(", ")}` : ""}`;
    case "tagged":
      return `added tags ${change.tags.join(", ")}`;
    case "untagged":
      return `removed tags ${change.tags.join(", ")}`;
    case "moved":
      return `moved from ${change.from} to ${change.to}`;
    case "claimed":
      return "took the card";
    case "finished":
      return `finished, moving from ${change.from} to ${change.to}:\n${change.summary.replace(/^/gm, "    ")}`;
  }
}

function printCard(card: CardDetails): void {
  console.log(`#${card.id}  ${card.title}`);
  const facts = [`column ${card.column}`, card.tags.length ? `tags ${card.tags.join(", ")}` : "", card.holder ? `held by ${card.holder}` : ""];
  console.log(facts.filter(Boolean).join("  ·  "));
  if (card.description) console.log(`\n${card.description}`);
  console.log("\nComments:");
  if (card.comments.length === 0) console.log("none");
  for (const { at, author, text } of card.comments) console.log(`${new Date(at).toLocaleString()}  ${author}\n${text.replace(/^/gm, "    ")}`);
  console.log("\nHistory:");
  for (const { at, actor, change } of card.history) console.log(`${new Date(at).toLocaleString()}  ${actor}  ${changed(change)}`);
}

function describeLesson({ cause, title, lesson, evidence, notebook }: Lesson): string {
  return `${title}  (${cause}, for notebooks/${notebook}.md)\n${lesson.replace(/^/gm, "    ")}\n    Because: ${evidence}`;
}

function printRetro({ whatHappened, lessons }: Retro): void {
  console.log(whatHappened);
  console.log(lessons.length === 0 ? "\nNo lessons to propose." : "\nProposed lessons:");
  for (const proposed of lessons) console.log(`\n${describeLesson(proposed)}`);
}

function keep(cardId: number, { cause, title, lesson, evidence, notebook }: Lesson): string {
  const file = join(notebooksDir, `${notebook}.md`);
  const today = new Date().toLocaleDateString("sv");
  mkdirSync(notebooksDir, { recursive: true });
  appendFileSync(file, `\n## ${title} (${today})\n\n${lesson}\n\nLearned in the retro of #${cardId} (${cause}): ${evidence}\n`);
  return file;
}

async function approve(cardId: number, lessons: Lesson[]): Promise<void> {
  if (lessons.length === 0) return;
  if (!process.stdin.isTTY) throw new Error("Run mei board retro in a terminal to choose which lessons go into the notebooks");
  const chosen = await checkbox({
    message: "Write these lessons into the notebooks",
    choices: lessons.map((lesson) => ({ name: `${lesson.title}  (notebooks/${lesson.notebook}.md)`, value: lesson })),
  });
  for (const lesson of chosen) console.log(`Wrote "${lesson.title}" into ${keep(cardId, lesson)}`);
  if (chosen.length === 0) console.log("No lessons written");
}

await runCommand(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      description: { type: "string", default: "" },
      tag: { type: "string", multiple: true, default: [] },
      column: { type: "string" },
      to: { type: "string" },
      summary: { type: "string" },
    },
  });
  const [action, ...args] = positionals;
  const turnToken = process.env.MEI_WORKER_TURN;
  if (action === "finish" && args.length === 1 && values.to !== undefined && values.summary !== undefined) {
    if (!turnToken) throw new Error("Only a running worker can finish its card");
    const id = cardId(args[0]);
    await request({ type: "finishCard", id, to: values.to, summary: values.summary, turnToken });
    console.log(`Recorded finish for #${id}; mei will move it to ${values.to} when the run ends`);
    return;
  }
  const print = <T>(reply: T, asText: (reply: T) => void) => (values.json ? console.log(JSON.stringify(reply, null, 2)) : asText(reply));
  if (action === undefined) {
    const { columns } = await request({ type: "board" });
    print(columns, printBoard);
    return;
  }
  if (action === "show" && args.length === 1) {
    const { card } = await request({ type: "card", id: cardId(args[0]) });
    print(card, printCard);
    return;
  }
  if (action === "tags" && args.length === 0) {
    const { tags } = await request({ type: "tags" });
    print(tags, (tags) => console.log(tags.join("\n") || "No tags yet"));
    return;
  }
  if (action === "add" && args.length === 1) {
    const { id, nobodyCanTake } = await request({
      type: "addCard",
      card: { title: args[0], description: values.description, tags: values.tag, column: values.column, sessionId: process.env.PI_SESSION_ID },
    });
    console.log(nobodyCanTake ? `Added #${id}, but no worker can take it` : `Added #${id}`);
    return;
  }
  if (action === "comment" && args.length === 2) {
    const id = cardId(args[0]);
    await request({ type: "editCard", edit: { action: "comment", id, text: args[1] }, turnToken });
    console.log(`Commented on #${id}`);
    return;
  }
  if ((action === "tag" || action === "untag") && args.length >= 2) {
    const [card, ...tags] = args;
    const id = cardId(card);
    await request({ type: "editCard", edit: { action, id, tags }, turnToken });
    console.log(`${action === "tag" ? "Tagged" : "Untagged"} #${id}`);
    return;
  }
  if (action === "move" && args.length === 2) {
    const id = cardId(args[0]);
    await request({ type: "editCard", edit: { action, id, column: args[1] }, turnToken });
    console.log(`Moved #${id} to ${args[1]}`);
    return;
  }
  if (action === "retro" && args.length === 1) {
    const id = cardId(args[0]);
    console.error(`Holding a retro on #${id}; this reads every worker session and can take a few minutes`);
    const { retro } = await request({ type: "retro", id });
    print(retro, printRetro);
    if (!values.json) await approve(id, retro.lessons);
    return;
  }
  throw new Error(usage);
});
