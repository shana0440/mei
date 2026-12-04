import { parseArgs } from "node:util";
import { request, runCommand } from "./client.ts";
import type { JobListing } from "./jobs.ts";

const usage = `Usage:
  mei job list [--json]
  mei job show <name> [--json]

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

await runCommand(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "boolean" } } });
  const [action, ...args] = positionals;
  const print = <T>(reply: T, asText: (reply: T) => void) => (values.json ? console.log(JSON.stringify(reply, null, 2)) : asText(reply));
  if (action === "list" && args.length === 0) {
    const { jobs } = await request({ type: "jobs" });
    print(jobs, (jobs) => console.log(jobs.map(summary).join("\n") || "No jobs; add one as jobs/<name>.toml in mei's home"));
    return;
  }
  if (action === "show" && args.length === 1) {
    print((await request({ type: "jobDetails", name: args[0] })).job, printJob);
    return;
  }
  throw new Error(usage);
});
