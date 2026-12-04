import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { runCommand } from "./client.ts";

const usage = `Usage:
  mei model list [search] [--json]

The models Pi-Bolt can run, as the provider/id a job or worker names in model.`;

function availableModels(search: string[]): string[] {
  const { stdout, stderr, status, error } = spawnSync("pi-bolt", ["--list-models", ...search], { encoding: "utf8" });
  if (error) throw new Error(`pi-bolt did not start: ${error.message}`);
  if (status !== 0) throw new Error(stderr.trim() || `pi-bolt --list-models exited with status ${status}`);
  const [header, ...rows] = stdout.trimEnd().split("\n");
  if (!header?.startsWith("provider")) return [];
  return rows.map((row) => row.trim().split(/\s+/)).map(([provider, id]) => `${provider}/${id}`);
}

await runCommand(async () => {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { json: { type: "boolean" } } });
  const [action, ...search] = positionals;
  if (action !== "list" || search.length > 1) throw new Error(usage);
  const models = availableModels(search);
  console.log(values.json ? JSON.stringify(models, null, 2) : models.join("\n") || (search.length ? `No models match "${search[0]}"` : "No models; sign Pi-Bolt in to a provider"));
});
