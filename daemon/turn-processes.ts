import { readdirSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export const turnVariable = "MEI_WORKER_TURN";
const stopGraceMs = 5000;
const pollMs = 250;

function processesOf(token: string): number[] {
  const marker = `${turnVariable}=${token}`;
  return readdirSync("/proc").filter((entry) => /^\d+$/.test(entry)).map(Number).filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(marker);
    } catch {
      return false;
    }
  });
}

export async function stopLeftovers(token: string): Promise<number[]> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    for (const pid of processesOf(token)) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
    for (let waited = 0; waited < stopGraceMs && processesOf(token).length > 0; waited += pollMs) await sleep(pollMs);
  }
  return processesOf(token);
}
