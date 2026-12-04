import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { request, runCommand } from "./client.ts";
import { checked, jobFile } from "./jobs.ts";
import type { JobListing } from "./jobs.ts";

const usage = `Usage:
  mei job list [--json]
  mei job show <name> [--json]
  mei job add <name> '<settings>' [--json]

Settings are JSON with the keys of a job file, like
  {"model": "anthropic/claude-opus-5-5", "takes_from": ["TODO"], "requires_tags": [], "instructions": "..."}
Pass - to read them from stdin.

A job is a file in jobs/ in mei's home; each worker in workers/ does one.`;

function summary(job: JobListing): string {
  if ("error" in job) return `${job.name}  invalid: ${job.error}`;
  const { model, takes_from, requires_tags } = job.settings;
  return [job.name, model, `takes from ${takes_from.join(", ")}`, requires_tags.length ? `requires ${requires_tags.join(", ")}` : "",
    job.workers.length ? `done by ${job.workers.join(", ")}` : "no workers"].filter(Boolean).join("  ");
}

function printJob(job: JobListing): void {
  console.log(`${job.name}  revision ${job.revision}`);
  if ("error" in job) {
    console.log(`invalid: ${job.error}`);
  } else {
    console.log(`model          ${job.settings.model}`);
    console.log(`takes from     ${job.settings.takes_from.join(", ")}`);
    console.log(`requires tags  ${job.settings.requires_tags.join(", ") || "none"}`);
  }
  console.log(`done by        ${job.workers.join(", ") || "no workers"}`);
  if ("settings" in job && job.settings.instructions) console.log(`\nInstructions:\n${job.settings.instructions.replace(/^(?=.)/gm, "  ")}`);
}

function settingsFrom(arg: string): unknown {
  const text = arg === "-" ? readFileSync(0, "utf8") : arg;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Settings are not JSON: ${(error as Error).message}`);
  }
}

await runCommand(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "boolean" } } });
  const [action, ...args] = positionals;
  const print = <T>(reply: T, asText: (reply: T) => void) => (values.json ? console.log(JSON.stringify(reply, null, 2)) : asText(reply));
  if (action === "list" && args.length === 0) {
    const { jobs } = await request({ type: "jobs" });
    print(jobs, (jobs) => console.log(jobs.map(summary).join("\n") || "No jobs; add one with mei job add"));
    return;
  }
  if (action === "show" && args.length === 1) {
    print((await request({ type: "jobDetails", name: args[0] })).job, printJob);
    return;
  }
  if (action === "add" && args.length === 2) {
    const [name, settings] = args;
    const saved = await request({ type: "saveTeam", change: { kind: "job", name, settings: checked(jobFile, settingsFrom(settings)), replace: false } });
    print({ name, ...saved }, () => console.log(`Added job ${name}`));
    return;
  }
  throw new Error(usage);
});
