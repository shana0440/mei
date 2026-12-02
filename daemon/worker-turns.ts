import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { applyFinish, claimCard, getCard, listBoard, sendToAttention } from "./board.ts";
import type { Board, Turn } from "./board.ts";
import { canTake } from "./jobs.ts";
import type { Team, Worker } from "./jobs.ts";
import { home, logsDir, workerSessionsDir } from "./paths.ts";
import { run } from "./runner.ts";

export function startTurns(db: DatabaseSync, current: () => { board: Board; team: Team }) {
  const running = new Set<string>();

  async function perform(turn: Turn, worker: Worker, limits: Board): Promise<void> {
    let reason = "The run ended without a valid finish";
    try {
      for (let attempt = 0; attempt <= limits.correctiveResumes; attempt++) {
        const runs = Number(db.prepare(`SELECT COUNT(*) AS count FROM worker_runs r
          JOIN worker_turns t ON t.id = r.turn_id WHERE t.card_id = ?`).get(turn.cardId)?.count);
        if (runs >= limits.maxRunsPerCard) {
          reason = `${reason}; reached max_runs_per_card (${limits.maxRunsPerCard})`;
          break;
        }
        const runId = Number(db.prepare("INSERT INTO worker_runs (turn_id, started_at) VALUES (?, ?)")
          .run(turn.id, Date.now()).lastInsertRowid);
        const card = getCard(db, turn.cardId);
        const { board } = current();
        const columns = board.columns;
        const allowed = columns.find((column) => column.name === card.column)?.movesTo ?? [];
        const instructions = `You are ${worker.name}, doing the ${worker.job} job on card #${card.id}.
You are a worker, not the conversation owner. Do not read or write mei's memory/ or notebooks/, or load mei's home AGENTS.md. You have no personal memory. Read the project's own instructions when working in a project.
Work only on this card. Comment useful artifacts (such as a worktree path) as you go with mei board comment ${card.id} "...".
Before ending, record your finish with mei board finish ${card.id} --to <column> --summary "...". A finish is required even if you are blocked. The summary tells whoever comes next what you did and what remains. Ask questions in a comment and finish to ${board.waitingForUser} if that move is allowed.
Mei applies the finish and releases the card only after your run ends. Do not move it with mei board move.

${worker.instructions}`;
        const prompt = [
          attempt === 0 ? "Take this card through one turn." : `${reason}. Finish this card now using mei board finish. Do not just describe a finish in your reply.`,
          `Card and history (JSON):\n${JSON.stringify(card, null, 2)}`,
          `Board columns and descriptions (JSON):\n${JSON.stringify(columns, null, 2)}`,
          `You may finish to: ${allowed.join(", ") || "no column; report the problem in a comment"}.`,
        ].join("\n\n");
        let error = "";
        try {
          const result = await run({
            prompt,
            cwd: home,
            sessionId: turn.sessionId,
            sessionDir: workerSessionsDir,
            model: worker.model,
            contextFiles: false,
            appendSystemPrompt: instructions,
            env: { MEI_HOME: home, MEI_WORKER_TURN: turn.token },
            logFile: join(logsDir, `worker-${runId}.jsonl`),
            timeoutMinutes: limits.runTimeoutMinutes,
          });
          error = result.error;
        } catch (failure) {
          error = (failure as Error).message;
        }
        try {
          if (applyFinish(db, current().board, turn.token, Date.now())) return;
          reason = error ? `${error}; no valid finish was recorded` : "The run ended without a valid finish";
        } catch (failure) {
          reason = `The recorded finish is no longer valid: ${(failure as Error).message}`;
        }
        db.prepare("UPDATE worker_runs SET error = ? WHERE id = ?").run(reason, runId);
      }
      sendToAttention(db, current().board, turn.token, `${reason}; no valid finish after the allowed runs`, Date.now());
    } catch (error) {
      console.error(`Worker ${worker.name} on #${turn.cardId}: ${(error as Error).message}; the card stays held`);
    } finally {
      running.delete(worker.name);
    }
  }

  return {
    start(name: string): { cardId: number; sessionId: string } {
      const { board, team } = current();
      const worker = team.workers.find((candidate) => candidate.name === name);
      if (!worker) throw new Error(`No worker is named "${name}"`);
      if (running.has(name)) throw new Error(`${name} is already running`);
      const cards = listBoard(db, board).flatMap((column) => column.cards);
      const held = cards.find((card) => card.holder === name);
      if (held) throw new Error(`${name} already holds #${held.id}`);
      if (worker.paused) throw new Error(`${name} is paused; run mei worker resume ${name} first`);
      const card = cards.filter((card) => canTake(worker, card)).sort((a, b) => a.id - b.id)[0];
      if (!card) throw new Error(`${name} has no card it can take`);
      const turn = claimCard(db, board, card.id, name, randomUUID(), randomUUID(), Date.now());
      running.add(name);
      void perform(turn, worker, board);
      return { cardId: card.id, sessionId: turn.sessionId };
    },
  };
}
