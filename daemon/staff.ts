import { parseArgs } from "node:util";
import { request, runCommand } from "./client.ts";
import type { CardSummary } from "./dispatcher.ts";
import type { WorkerDetails, WorkerListing } from "./jobs.ts";

const usage = `Usage:
  mei worker list [--json]
  mei worker show <name> [--json]
  mei worker pause <name>
  mei worker resume <name>
  mei worker run <name> [--json]
  mei worker stop <name> [--kill]

Workers are the files in workers/ in mei's home, each doing a job from jobs/. Run mei reload after editing them.`;

function card({ id, title, tags }: CardSummary): string {
  return [`#${id}`, title, tags.join(", ")].filter(Boolean).join("  ");
}

function printWorkers(workers: WorkerListing[]): void {
  if (workers.length === 0) console.log("No workers; add one as workers/<name>.toml in mei's home");
  for (const worker of workers) {
    console.log([worker.name, worker.job, worker.paused ? "paused" : "", worker.holds ? `holds ${card(worker.holds)}` : "idle"]
      .filter(Boolean).join("  "));
  }
}

function printWorker(worker: WorkerDetails): void {
  console.log([worker.name, worker.job, worker.paused ? "paused, takes no new cards" : ""].filter(Boolean).join("  "));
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
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "boolean" }, kill: { type: "boolean" } } });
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
  if (action === "run" && args.length === 1) {
    const reply = await request({ type: "runWorker", name: args[0] });
    print(reply, ({ cardId }) => console.log(`Started ${args[0]} on #${cardId}; mei board show ${cardId} shows the result when the turn ends`));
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
  throw new Error(usage);
});
