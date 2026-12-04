import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "smol-toml";
import { z } from "zod";
import { attention, loadToml, missingOr, parseToml, text, workersCanTakeFrom } from "./board.ts";
import type { BoardSettings } from "./board.ts";
import type { CardSummary, ColumnListing } from "./dispatcher.ts";
import { jobsDir, workersDir } from "./paths.ts";
import { Refusal } from "./protocol.ts";
import { stringifyToml } from "./toml.ts";

const model = text.min(1, { error: "must name a model as provider/id" });
const columns = z.array(text, { error: "must be a list of column names" });
const tags = z.array(text, { error: "must be a list of tags" });

export const jobFile = z.strictObject({
  model,
  takes_from: columns,
  requires_tags: tags.default([]),
  instructions: text.default(""),
});

export const workerFile = z.strictObject({
  job: text,
  model: model.optional(),
  takes_from: columns.optional(),
  requires_tags: tags.optional(),
  instructions: text.default(""),
  paused: z.boolean({ error: "must be true or false" }).default(false),
});

export type WorkerSettings = {
  name: string;
  job: string;
  model: string;
  takesFrom: string[];
  requiresTags: string[];
  instructions: string;
  paused: boolean;
};

export type Team = { workers: WorkerSettings[]; takenFrom: string[] };
export type MarkedCard = CardSummary & { nobodyCanTake: boolean };
export type MarkedColumn = Omit<ColumnListing, "cards"> & { cards: MarkedCard[] };
export type WorkerListing = WorkerSettings & { holds: CardSummary | null };
export type WorkerDefinition = { settings: z.output<typeof workerFile>; revision: string };
export type WorkerDetails = WorkerListing & { canTake: CardSummary[]; definition: WorkerDefinition };

export function matchesWork(worker: WorkerSettings, card: { column: string; tags: string[] }): boolean {
  return worker.takesFrom.includes(card.column) && worker.requiresTags.every((tag) => card.tags.includes(tag));
}

export function canTake(worker: WorkerSettings, card: CardSummary): boolean {
  return !worker.paused && card.holder === null && matchesWork(worker, card)
    && (card.suitableWorkers === undefined || card.suitableWorkers.includes(worker.name));
}

export function nobodyCanTake(team: Team, card: CardSummary): boolean {
  return card.holder === null && !team.workers.some((worker) => canTake(worker, card));
}

export function markCards(team: Team, columns: ColumnListing[]): MarkedColumn[] {
  const stuck = (card: CardSummary) => team.takenFrom.includes(card.column) && nobodyCanTake(team, card);
  return columns.map((column) => ({ ...column, cards: column.cards.map((card) => ({ ...card, nobodyCanTake: stuck(card) })) }));
}

export function listWorker(worker: WorkerSettings, cards: CardSummary[]): WorkerListing {
  return { ...worker, holds: cards.find((card) => card.holder === worker.name) ?? null };
}

function tomlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((file) => file.endsWith(".toml")).sort().map((file) => join(dir, file));
}

function nameOf(path: string): string {
  return basename(path, ".toml");
}

function columnProblems(board: BoardSettings, takesFrom: string[], path: string): string[] {
  return takesFrom.flatMap((name) => {
    const column = board.columns.find((candidate) => candidate.name === name);
    if (!column) return [`${path}: takes_from "${name}" is not a column`];
    if (workersCanTakeFrom(column)) return [];
    if (column === attention) return [`${path}: takes_from "${name}" is where cards wait for the user; no worker takes from it`];
    const moves = column.movesTo.join(", ") || "no column";
    return [`${path}: takes_from "${name}" moves to ${moves}; a column workers take from must move to exactly one, where taking a card puts it`];
  });
}

/** Loads the team from its files, or as it would be with the file at change.path holding change.text, or removed when text is left out. */
export function loadTeam(board: BoardSettings, change?: { path: string; text?: string }): Team {
  const files = (dir: string) => {
    const kept = tomlFiles(dir).filter((path) => path !== change?.path);
    return change?.text !== undefined && change.path.startsWith(`${dir}/`) ? [...kept, change.path].sort() : kept;
  };
  const load = <S extends z.ZodType>(path: string, schema: S): z.output<S> =>
    change?.path === path && change.text !== undefined ? schema.parse(parse(change.text)) : loadToml(path, schema);
  const problems: string[] = [];
  const attempt = <T>(load: () => T): T | undefined => {
    try {
      return load();
    } catch (error) {
      problems.push((error as Error).message);
      return undefined;
    }
  };
  const jobs = new Map(files(jobsDir).map((path) => {
    const job = attempt(() => load(path, jobFile));
    if (job) problems.push(...columnProblems(board, job.takes_from, path));
    return [nameOf(path), job] as const;
  }));
  const workers = files(workersDir).flatMap((path): WorkerSettings[] => {
    const worker = attempt(() => load(path, workerFile));
    if (!worker) return [];
    if (!jobs.has(worker.job)) problems.push(`${path}: job "${worker.job}" is not defined in ${jobsDir}`);
    const job = jobs.get(worker.job);
    if (!job) return [];
    if (worker.takes_from) problems.push(...columnProblems(board, worker.takes_from, path));
    return [{
      name: nameOf(path),
      job: worker.job,
      model: worker.model ?? job.model,
      takesFrom: worker.takes_from ?? job.takes_from,
      requiresTags: worker.requires_tags ?? job.requires_tags,
      instructions: [job.instructions, worker.instructions].map((part) => part.trim()).filter(Boolean).join("\n\n"),
      paused: worker.paused,
    }];
  });
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const takenFrom = [...jobs.values()].flatMap((job) => job?.takes_from ?? []).concat(workers.flatMap((worker) => worker.takesFrom));
  return { workers, takenFrom: [...new Set(takenFrom)] };
}

export const definitionName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/, "Use a simple name without paths");
export const teamChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("job"), name: definitionName, settings: jobFile, replace: z.boolean().default(false), revision: z.string().optional() }),
  z.strictObject({ kind: z.literal("worker"), name: definitionName, settings: workerFile, replace: z.boolean().default(false), revision: z.string().optional() }),
]);
export type TeamChange = z.output<typeof teamChange>;

function checkRevision(path: string, kind: string, name: string, revision?: string): void {
  if (revision === undefined) return;
  const current = revisionOf(readFileSync(path, "utf8"));
  if (current !== revision) throw new Refusal("conflict", `The ${kind} "${name}" changed since revision ${revision}; it is now ${current}`);
}

export function saveTeam(board: BoardSettings, input: TeamChange): { team: Team; revision: string } {
  const change = checked(teamChange, input);
  const dir = change.kind === "job" ? jobsDir : workersDir;
  const path = join(dir, `${change.name}.toml`);
  if (existsSync(path) !== change.replace) {
    throw change.replace ? new Refusal("missing", `No ${change.kind} is named "${change.name}"`)
      : new Refusal("exists", `A ${change.kind} named "${change.name}" already exists; replace it to change it`);
  }
  if (change.replace) checkRevision(path, change.kind, change.name, change.revision);
  const text = stringifyToml(change.settings);
  const team = loadTeam(board, { path, text });
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, text, { flag: change.replace ? "w" : "wx" });
  return { team, revision: revisionOf(text) };
}

function deleteDefinition(board: BoardSettings, kind: "job" | "worker", name: string, revision: string | undefined, blocker: () => string | undefined): Team {
  const path = join(kind === "job" ? jobsDir : workersDir, `${checked(definitionName, name)}.toml`);
  if (!existsSync(path)) throw new Refusal("missing", `No ${kind} is named "${name}"`);
  checkRevision(path, kind, name, revision);
  const blocked = blocker();
  if (blocked) throw new Refusal("blocked", blocked);
  const team = loadTeam(board, { path });
  rmSync(path);
  return team;
}

export function deleteJob(board: BoardSettings, name: string, revision?: string): Team {
  return deleteDefinition(board, "job", name, revision, () => {
    const workers = workersByJob().get(name) ?? [];
    return workers.length > 0 ? `The job "${name}" is done by ${workers.join(", ")}; delete them or give them another job first` : undefined;
  });
}

export function deleteWorker(board: BoardSettings, name: string, holds: CardSummary | undefined, revision?: string): Team {
  return deleteDefinition(board, "worker", name, revision, () =>
    holds && `${name} holds #${holds.id}; wait for them to finish it, or mei worker stop ${name}, first`);
}

export function workerDefinition(name: string): WorkerDefinition {
  const path = join(workersDir, `${checked(definitionName, name)}.toml`);
  const text = readFileSync(path, "utf8");
  return { settings: parseToml(path, text, workerFile), revision: revisionOf(text) };
}

export function listJobs(): { name: string; settings: z.output<typeof jobFile> }[] {
  return tomlFiles(jobsDir).map((path) => ({ name: nameOf(path), settings: loadToml(path, jobFile) }));
}

export type JobSettings = z.output<typeof jobFile>;
export type JobListing = { name: string; revision: string; workers: string[] } & ({ settings: JobSettings } | { error: string });

export function revisionOf(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function workersByJob(): Map<string, string[]> {
  const byJob = new Map<string, string[]>();
  for (const path of tomlFiles(workersDir)) {
    try {
      const { job } = parse(readFileSync(path, "utf8"));
      if (typeof job === "string") byJob.set(job, [...(byJob.get(job) ?? []), nameOf(path)]);
    } catch {}
  }
  return byJob;
}

function describeJob(path: string, byJob: Map<string, string[]>): JobListing {
  const text = readFileSync(path, "utf8");
  const listing = { name: nameOf(path), revision: revisionOf(text), workers: byJob.get(nameOf(path)) ?? [] };
  try {
    return { ...listing, settings: parseToml(path, text, jobFile) };
  } catch (error) {
    return { ...listing, error: (error as Error).message };
  }
}

export function describeJobs(): JobListing[] {
  const byJob = workersByJob();
  return tomlFiles(jobsDir).map((path) => describeJob(path, byJob));
}

export function checked<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return result.data;
}

export function describeJobNamed(name: string): JobListing {
  const path = join(jobsDir, `${checked(definitionName, name)}.toml`);
  if (!existsSync(path)) throw new Refusal("missing", `No job is named "${name}"`);
  return describeJob(path, workersByJob());
}

export function listWorkerDefinitions(): { name: string; settings: z.output<typeof workerFile> }[] {
  return tomlFiles(workersDir).map((path) => ({ name: nameOf(path), settings: loadToml(path, workerFile) }));
}

export function setPaused(board: BoardSettings, name: string, paused: boolean): Team {
  if (!loadTeam(board).workers.some((worker) => worker.name === name)) throw new Error(`No worker is named "${name}"`);
  const path = join(workersDir, `${name}.toml`);
  const text = readFileSync(path, "utf8");
  const kept = text.split("\n").filter((line) => !/^\s*paused\s*=/.test(line)).join("\n").replace(/\n*$/, "\n");
  const edited = paused ? `${kept}paused = true\n` : kept;
  const { paused: _, ...settings } = parse(text);
  if (!isDeepStrictEqual({ ...parse(edited) }, paused ? { ...settings, paused } : settings)) {
    throw new Error(`Could not change ${path} safely; set paused = ${paused} in it by hand and run mei reload`);
  }
  writeFileSync(path, edited);
  return loadTeam(board);
}
