import { parseArgs } from "node:util";
import { request, runCommand } from "./client.ts";
import type { JobListing } from "./jobs.ts";

const usage = `Usage:
  mei job list [--json]

A job is a file in jobs/ in mei's home; each worker in workers/ does one.`;

function summary(job: JobListing): string {
  if ("error" in job) return `${job.name}  invalid: ${job.error}`;
  const { model, takes_from, requires_tags } = job.settings;
  return [job.name, model, `takes from ${takes_from.join(", ")}`, requires_tags.length ? `requires ${requires_tags.join(", ")}` : "",
    job.workers.length ? `done by ${job.workers.join(", ")}` : "no workers"].filter(Boolean).join("  ");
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
  throw new Error(usage);
});
