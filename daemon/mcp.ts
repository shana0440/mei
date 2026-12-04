import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { request } from "./client.ts";
import { teamChange } from "./jobs.ts";
import { scheduleChange } from "./schedules.ts";

const server = new McpServer({ name: "mei", version: "1.0.0" });
const text = z.string().trim().min(1);
const id = z.number().int().positive();
const name = z.string().min(1);
const empty = z.strictObject({});

function tool<S extends z.ZodRawShape>(name: string, description: string, schema: z.ZodObject<S>, call: (args: z.output<z.ZodObject<S>>) => Promise<unknown>) {
  server.registerTool<z.ZodRawShape, z.ZodObject<S>>(name, { description, inputSchema: schema }, async (args) => {
    try {
      const result = await call(schema.parse(args));
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
    }
  });
}

const turnToken = process.env.MEI_WORKER_TURN;
if (turnToken !== undefined) {
  const held = () => request({ type: "heldCard", turnToken });
  const { allowed } = await held();
  tool("card", "Read the card you hold, with comments, history and allowed finish columns.", empty, held);
  tool("comment", "Leave information for whoever takes your held card next.", z.strictObject({ text }), async ({ text }) => {
    const { card } = await held();
    return request({ type: "editCard", edit: { action: "comment", id: card.id, text }, turnToken });
  });
  tool("finish", "Record your handoff. The card moves only after your run exits. End your turn after finishing.", z.strictObject({ to: z.enum(allowed), summary: text }), async ({ to, summary }) => {
    const { card } = await held();
    return request({ type: "finishCard", id: card.id, to, summary, turnToken });
  });
} else {
  const fromSession = process.env.MEI_SESSION_ID ?? process.env.PI_SESSION_ID;
  tool("board", "Read board columns, descriptions and cards. Consult workers before delegating new work.", empty, () => request({ type: "board" }));
  tool("card", "Read a card, including comments, history and linked sessions for a retrospective.", z.strictObject({ id }), (args) => request({ type: "card", ...args }));
  tool("tags", "List tags in use.", empty, () => request({ type: "tags" }));
  tool("add_card", "Delegate work using truthful tags and suitableWorkers selected from the workers capability roster. Only those workers may claim it in the chosen column. Returns action=delegated with a card id (busy workers queue it), or action=handle_directly with a reason and no card created. On handle_directly, do the work yourself when possible; do not retry with invented tags or request staffing.", z.strictObject({ title: text, description: text, tags: z.array(text).default([]), column: text.optional(), suitableWorkers: z.array(text).describe("Names of workers whose capabilities genuinely fit; empty means handle directly") }), ({ suitableWorkers, ...card }) => request({ type: "delegateCard", suitableWorkers, card: { ...card, sessionId: fromSession } }));
  tool("comment", "Comment on a card, including the user's answer to a worker.", z.strictObject({ id, text }), ({ id, text }) => request({ type: "editCard", edit: { action: "comment", id, text } }));
  tool("move_card", "Move an unheld card to a column.", z.strictObject({ id, column: text }), (args) => request({ type: "editCard", edit: { action: "move", ...args } }));
  tool("tag_card", "Add or remove card tags.", z.strictObject({ id, tags: z.array(text).min(1), remove: z.boolean().default(false) }), ({ remove, ...args }) => request({ type: "editCard", edit: { action: remove ? "untag" : "tag", ...args } }));
  tool("background", "Run a self-contained task for an explicit independent background or later-work request, not as a duration-based substitute for board routing or direct fallback. Use say for a literal reminder without an agent. Results return to this conversation.", z.strictObject({ text, at: z.number().int().optional().describe("Unix time in milliseconds"), say: z.boolean().default(false) }), (args) => request({ type: "task", ...args, fromSession }));
  tool("watch", "Watch a long shell script in this run's folder, then wake this conversation with its outcome. Do not start detached scripts yourself.", z.strictObject({ command: text }), (args) => request({ type: "watch", ...args, folder: process.env.MEI_CWD ?? process.cwd(), fromSession }));
  tool("tasks", "List queued and running background tasks and scripts.", empty, () => request({ type: "tasks" }));
  tool("cancel", "Cancel a waiting or running background task or watched script.", z.strictObject({ eventId: id }), (args) => request({ type: "cancel", ...args }));
  tool("schedules", "List schedules and their next firing times.", empty, () => request({ type: "schedules" }));
  tool("schedule", "Create, explicitly replace, enable, disable or remove a schedule. Prompt and script files must already exist. Validates before saving and applies immediately.", z.strictObject({ change: scheduleChange }), (args) => request({ type: "schedule", ...args }));
  tool("run_schedule", "Queue a scheduled job now. Agent work runs after this turn.", z.strictObject({ name }), (args) => request({ type: "job", ...args }));
  tool("settings", "Read available roles and raw job and worker definitions for explicit staffing or scheduling requests. Worker definitions contain only their own settings, before job inheritance.", empty, () => request({ type: "settings" }));
  tool("save_team", [
    "Create or explicitly replace a job or worker definition. Validates the whole team before saving and applies for the next card. Ask the user about what the conversation leaves open.",
    "A job is reusable work that workers do; workers remember nothing between cards. Settle what it does and when its work on a card is done. takes_from: columns from board that move to exactly one column, where taking a card puts it; if none fits, ask the user how to change board.toml, then reload. requires_tags: tags a card needs, such as ready-for-agent; see tags. model: the model of the role in settings whose use fits the work, or the model the user names. instructions: how to work, where to find files, what to comment (worktree paths, PR links) and what belongs in the handoff; leave the destination to the columns' descriptions, which workers see. A job does nothing without a worker: offer to add one.",
    "A worker is named and does one existing job, setting only what differs from it. model, takes_from and requires_tags replace the job's, so keep every tag still needed; tags can split cards among workers of one job, such as project/mei and project/web. instructions are added after the job's.",
    "To change a definition, start from its raw entry in settings, keep what is not changing, and replace it with the complete revised definition. Afterwards use worker and board to tell the user which cards a worker can take and which still have nobody to take them.",
  ].join("\n\n"), z.strictObject({ change: teamChange }), (args) => request({ type: "saveTeam", ...args }));
  tool("delete_job", "Delete a job's definition when the user asks. Refused while any worker does the job: delete those workers or give them another job first.", z.strictObject({ name }), (args) => request({ type: "deleteJob", ...args }));
  tool("delete_worker", "Delete a worker's definition when the user asks. Its job and cards stay. Refused while it holds a card: wait for it to finish, or use stop_worker if the user wants it interrupted.", z.strictObject({ name }), (args) => request({ type: "deleteWorker", ...args }));
  tool("workers", "Read actual worker capabilities before delegating: effective job instructions, required tags, columns, paused state and held cards. A held card means busy, not unsuitable.", empty, () => request({ type: "workers" }));
  tool("worker", "Read a worker's held card and eligible cards.", z.strictObject({ name }), (args) => request({ type: "worker", ...args }));
  tool("pause_worker", "Pause or resume taking new cards; does not interrupt held work.", z.strictObject({ name, paused: z.boolean() }), (args) => request({ type: "pauseWorker", ...args }));
  tool("stop_worker", "Interrupt a worker; kill skips the graceful handoff and sends its card to attention.", z.strictObject({ name, kill: z.boolean().default(false) }), (args) => request({ type: "stopWorker", ...args }));
  tool("status", "Read recent daemon events and timers.", empty, () => request({ type: "status" }));
  tool("history", "Read the user-facing messages in this conversation.", empty, () => request({ type: "history", sessionId: fromSession }));
  tool("reload", "Validate and apply manually edited home configuration.", empty, () => request({ type: "reload" }));
}

await server.connect(new StdioServerTransport());
