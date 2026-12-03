import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Config } from "./config.ts";
import type { Dispatcher } from "./dispatcher.ts";
import { chatSessionsDir, home, logsDir, notebooksDir, retroPromptPath, workerSessionsDir } from "./paths.ts";
import { findRole } from "./router.ts";
import { run } from "./runner.ts";
import { conversation, findSession } from "./sessions.ts";

const lesson = z.object({
  cause: z.enum(["missing information", "planning went wrong", "work went wrong"]),
  title: z.string().min(1),
  lesson: z.string().min(1),
  evidence: z.string().min(1),
  notebook: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
});
const answer = z.object({ whatHappened: z.string(), lessons: z.array(lesson) });

export type Lesson = z.output<typeof lesson>;
export type Retro = z.output<typeof answer>;

type Sources = { db: DatabaseSync; config: Config; dispatcher: Dispatcher };

function transcriptIn(dir: string, sessionId: string): string | null {
  const file = existsSync(dir) ? readdirSync(dir).find((name) => name.endsWith(`${sessionId}.jsonl`)) : undefined;
  return file ? join(dir, file) : null;
}

function origin({ db, dispatcher }: Sources, sessionId: string | null) {
  if (sessionId === null) return { addedFrom: "a terminal" };
  const turn = dispatcher.turnOf(sessionId);
  if (turn) return { addedFrom: `${turn.worker}'s turn on card #${turn.cardId}`, transcript: transcriptIn(workerSessionsDir, sessionId) };
  return { addedFrom: "a conversation with the user", transcript: transcriptIn(chatSessionsDir, sessionId), messages: conversation(db, sessionId) };
}

export async function holdRetro(sources: Sources, cardId: number, signal: AbortSignal): Promise<Retro> {
  const { db, config, dispatcher } = sources;
  const [card, ...subCards] = dispatcher.withSubCards(cardId).map(({ turns, ...card }) => ({
    ...card,
    workerSessions: turns.map(({ worker, sessionId }) => ({ worker, transcript: transcriptIn(workerSessionsDir, sessionId) })),
  }));
  const data = {
    card,
    subCards,
    origin: origin(sources, card.sessionId),
    notebooks: { folder: notebooksDir, files: existsSync(notebooksDir) ? readdirSync(notebooksDir) : [] },
  };
  const files = join(logsDir, `retro-${cardId}-${Date.now()}`);
  writeFileSync(`${files}.json`, JSON.stringify(data, null, 2));
  const { ok, response, error } = await run({
    prompt: `${readFileSync(retroPromptPath, "utf8")}${files}.json`,
    cwd: home,
    model: findRole(config, card.sessionId === null ? undefined : findSession(db, card.sessionId)?.role).model,
    tools: ["read", "grep", "find", "ls"],
    contextFiles: false,
    logFile: `${files}.jsonl`,
    timeoutMinutes: config.background.timeoutMinutes,
    signal,
  });
  if (!ok) throw new Error(`The retro failed: ${error}`);
  try {
    return answer.parse(JSON.parse(response.slice(response.indexOf("{"), response.lastIndexOf("}") + 1)));
  } catch (invalid) {
    throw new Error(`The retro gave no usable answer: ${(invalid as Error).message}\n\n${response}`);
  }
}
