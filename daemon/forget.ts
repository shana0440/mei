import { parseArgs } from "node:util";
import { request, runCommand } from "./client.ts";

const usage = "Usage: mei memory reset --yes";

await runCommand(async () => {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { yes: { type: "boolean" } } });
  if (positionals.length !== 1 || positionals[0] !== "reset") throw new Error(usage);
  if (!values.yes) {
    throw new Error("This permanently deletes memory, notebooks and conversations. Confirm with: mei memory reset --yes (or npm run memory -- reset --yes)");
  }
  await request({ type: "reset" });
  console.log("Memory and conversations cleared.");
});
