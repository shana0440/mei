import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const { MEI_NODE, MEI_MCP_SERVER, MEI_HOME, MEI_SESSION_ID, MEI_CWD, MEI_WORKER_TURN } = process.env;
  if (!MEI_NODE || !MEI_MCP_SERVER || !MEI_HOME || !MEI_CWD) throw new Error("Missing mei MCP run environment");
  pi.registerMcpServer(`mei_${randomUUID().replaceAll("-", "")}`, {
    command: MEI_NODE,
    args: [MEI_MCP_SERVER],
    cwd: MEI_CWD,
    exposure: "direct",
    env: {
      MEI_HOME,
      MEI_CWD,
      ...(MEI_SESSION_ID ? { MEI_SESSION_ID } : {}),
      ...(MEI_WORKER_TURN !== undefined ? { MEI_WORKER_TURN } : {}),
    },
  });
}
