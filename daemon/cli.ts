import { runCommand } from "./client.ts";

const usage = `Usage:
  mei chat [--debug] "<prompt>"
  mei history [session-id]
  mei status
  mei reload
  mei memory reset --yes
  mei dream
  mei listen [--after <event number>]
  mei schedule list|run|add|remove|enable|disable ...
  mei background add|watch|list|cancel ...
  mei board [show|tags|columns|add|comment|tag|untag|move|finish] ...
  mei job list|show|add|update|delete ...
  mei worker list|show|add|update|delete|pause|resume|stop ...
  mei model list [search]
  mei config [get <key> | set <key> <value>]
  mei update

Connects to the running mei daemon; mei config, mei model and mei update also work while it is stopped.`;

const modules: Record<string, string> = { config: "configure", memory: "forget", board: "cards", worker: "staff" };

await runCommand(async () => {
  const command = process.argv[2];
  if (!command || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }
  if (!["chat", "history", "status", "reload", "memory", "dream", "listen", "schedule", "background", "board", "job", "worker", "model", "config", "update"].includes(command)) {
    throw new Error(`Unknown command "${command}"\n\n${usage}`);
  }
  if ((command === "status" || command === "dream") && process.argv.length > 3) throw new Error(`Usage: mei ${command}`);
  process.argv.splice(2, 1);
  await import(`./${modules[command] ?? command}.ts`);
});
