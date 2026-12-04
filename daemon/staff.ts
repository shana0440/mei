import { parseArgs } from "node:util";
import { request, runCommand, settingsFrom } from "./client.ts";
import { checked, workerFile } from "./jobs.ts";
import type { CardSummary } from "./dispatcher.ts";
import type { WorkerDetails, WorkerListing } from "./jobs.ts";

const usage = `Usage:
  mei worker list [--json]
  mei worker show <name> [--json]
  mei worker pause <name>
  mei worker resume <name>
  mei worker stop <name> [--kill]
  mei worker add <name> '<settings>' [--json]
  mei worker update <name> '<settings>' [--revision <revision>] [--json]
  mei worker delete <name> [--revision <revision>] [--json]

Workers are the files in workers/ in mei's home, each doing a job from jobs/. Run mei reload after editing them.
Settings are JSON with the keys of a worker file, like
  {"job": "developer", "requires_tags": ["project/mei"], "instructions": "Prefer small commits."}
Pass - to read them from stdin. update replaces all of a worker's settings; a setting left out comes from
the job again. With --revision, update and delete go ahead only if the file is still the revision mei worker
show gave. A worker holding a card can't be deleted.`;

function card({ id, title, tags }: CardSummary): string {
  return [`#${id}`, title, tags.join(", ")].filter(Boolean).join("  ");
}

function printWorkers(workers: WorkerListing[]): void {
  if (workers.length === 0) console.log("No workers; add one with mei worker add");
  for (const worker of workers) {
    console.log([worker.name, worker.job, worker.paused ? "paused" : "", worker.holds ? `holds ${card(worker.holds)}` : "idle"]
      .filter(Boolean).join("  "));
  }
}

function printWorker(worker: WorkerDetails): void {
  console.log([worker.name, worker.job, worker.paused ? "paused, takes no new cards" : ""].filter(Boolean).join("  "));
  console.log(`revision       ${worker.definition.revision}`);
  console.log(`model          ${worker.model}`);
  console.log(`takes from     ${worker.takesFrom.join(", ")}`);
  console.log(`requires tags  ${worker.requiresTags.join(", ") || "none"}`);
  console.log(`holds          ${worker.holds ? card(worker.holds) : "nothing"}`);
  if (worker.instructions) console.log(`\nInstructions:\n${worker.instructions.replace(/^(?=.)/gm, "  ")}`);
  console.log("\nCan take:");
  if (worker.canTake.length === 0) console.log(worker.paused ? "  nothing while paused" : "  nothing on the board");
  for (const candidate of worker.canTake) console.log(`  ${card(candidate)}`);
}

await runCommand(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "boolean" }, kill: { type: "boolean" }, revision: { type: "string" } } });
  const [action, ...args] = positionals;
  const print = <T>(reply: T, asText: (reply: T) => void) => (values.json ? console.log(JSON.stringify(reply, null, 2)) : asText(reply));
  if (action === "list" && args.length === 0) {
    print((await request({ type: "workers" })).workers, printWorkers);
    return;
  }
  if (action === "show" && args.length === 1) {
    print((await request({ type: "worker", name: args[0] })).worker, printWorker);
    return;
  }
  if (action === "stop" && args.length === 1) {
    const kill = values.kill ?? false;
    const { cardId } = await request({ type: "stopWorker", name: args[0], kill });
    console.log(kill ? `Stopped ${args[0]}; #${cardId} goes to attention` : `Stopped ${args[0]}; they are resumed once to comment and finish #${cardId}`);
    return;
  }
  if ((action === "pause" || action === "resume") && args.length === 1) {
    const paused = action === "pause";
    await request({ type: "pauseWorker", name: args[0], paused });
    console.log(paused ? `Paused ${args[0]}; they take no new cards until mei worker resume ${args[0]}` : `Resumed ${args[0]}`);
    return;
  }
  if ((action === "add" || action === "update") && args.length === 2) {
    const [name, settings] = args;
    const replace = action === "update";
    const change = { kind: "worker" as const, name, settings: checked(workerFile, settingsFrom(settings)), replace, revision: values.revision };
    const saved = await request({ type: "saveTeam", change });
    print({ name, ...saved }, () => console.log(`${replace ? "Updated" : "Added"} worker ${name}`));
    return;
  }
  if (action === "delete" && args.length === 1) {
    await request({ type: "deleteWorker", name: args[0], revision: values.revision });
    print({ name: args[0] }, () => console.log(`Deleted worker ${args[0]}`));
    return;
  }
  throw new Error(usage);
});
