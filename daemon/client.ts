import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { socketPath } from "./paths.ts";
import { Refusal } from "./protocol.ts";
import type { Message, Reply, RefusalReason, RequestType } from "./protocol.ts";

export class DaemonNotRunning extends Error {
  constructor() {
    super("The mei daemon is not running. Start it with: npm run daemon");
  }
}

export function stream<T extends RequestType>(message: Message<T>, onLine: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const connection = connect(socketPath);
    let received = "";
    connection.setEncoding("utf8");
    connection.on("connect", () => connection.write(`${JSON.stringify(message)}\n`));
    connection.on("error", (error: NodeJS.ErrnoException) => {
      const notRunning = error.code === "ENOENT" || error.code === "ECONNREFUSED";
      reject(notRunning ? new DaemonNotRunning() : error);
    });
    connection.on("data", (chunk: string) => {
      const lines = (received + chunk).split("\n");
      received = lines.pop() ?? "";
      lines.forEach(onLine);
    });
    connection.on("end", resolve);
  });
}

export async function request<T extends RequestType>(
  message: Message<T>,
  onLine: (line: unknown) => void = () => {},
): Promise<Reply<T>> {
  let last: string | undefined;
  await stream(message, (line) => {
    if (last !== undefined) onLine(JSON.parse(last));
    last = line;
  });
  if (last === undefined) throw new Error("The mei daemon stopped before replying");
  const reply: Reply<T> & { error?: string; reason?: RefusalReason } = JSON.parse(last);
  if (reply.error) throw reply.reason ? new Refusal(reply.reason, reply.error) : new Error(reply.error);
  return reply;
}

/** Settings given as a JSON argument, or read from stdin when the argument is -. */
export function settingsFrom(arg: string): unknown {
  const text = arg === "-" ? readFileSync(0, "utf8") : arg;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Settings are not JSON: ${(error as Error).message}`);
  }
}

export async function runCommand(command: () => Promise<void>): Promise<void> {
  try {
    await command();
  } catch (error) {
    const { message } = error as Error;
    const reason = error instanceof Refusal ? error.reason : undefined;
    console.error(process.argv.includes("--json") ? JSON.stringify({ error: message, reason }) : message);
    process.exit(1);
  }
}
