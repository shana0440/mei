import type { DatabaseSync } from "node:sqlite";

export type ConversationMessage = { eventId: number; sessionId: string | null; at: number; role: "user" | "assistant"; text: string };

export function conversation(db: DatabaseSync, sessionId?: string): ConversationMessage[] {
  return db.prepare(`SELECT * FROM messages WHERE (? IS NULL OR sessionId = ?)
    ORDER BY at, eventId, role DESC`).all(sessionId ?? null, sessionId ?? null) as ConversationMessage[];
}

export type Session = {
  id: string;
  topic: string;
  role: string;
  model: string | null;
  folder: string;
  context: string;
  lastActiveAt: number;
  summary: string | null;
};

export type SummarizedSession = { id: string; topic: string; closedAt: number; summary: string };

export type RecentMessage = { id: number; sessionId: string; topic: string; at: number; message: string; reply: string };

type NewSession = { id: string; topic: string; role: string; model?: string | null; folder: string; context: string };

export function openSession(db: DatabaseSync, session: NewSession): void {
  const { id, topic, role, model, folder, context } = session;
  db.prepare(
    `INSERT INTO sessions (id, topic, role, model, folder, context) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  ).run(id, topic, role, model ?? null, folder, context);
}

export function findSession(db: DatabaseSync, id: string): Session | undefined {
  return db
    .prepare(
      `SELECT id, topic, role, model, folder, context, summary,
         (SELECT COALESCE(MAX(finished_at), 0) FROM events
          WHERE session_id = sessions.id AND type IN ('user.message', 'task.background', 'task.script', 'card.report', 'timer.fired')) AS lastActiveAt
       FROM sessions WHERE id = ?`,
    )
    .get(id) as Session | undefined;
}

export function recentMessages(db: DatabaseSync, limit: number): RecentMessage[] {
  return db
    .prepare(
      `SELECT events.id, sessions.id AS sessionId, sessions.topic, events.finished_at AS at,
         CASE events.type WHEN 'timer.fired' THEN 'Scheduled run of ' || json_extract(events.payload, '$.name')
           ELSE COALESCE(json_extract(events.payload, '$.text'), json_extract(events.payload, '$.command'), json_extract(events.payload, '$.title')) END AS message,
         COALESCE(events.error, events.result, events.handoff) AS reply
       FROM events JOIN sessions ON sessions.id = events.session_id
       WHERE (events.type IN ('user.message', 'task.background', 'task.script', 'card.report')
              OR events.type = 'timer.fired' AND json_extract(events.payload, '$.notify'))
         AND events.status IN ('done', 'failed')
       ORDER BY events.id DESC LIMIT ?`,
    )
    .all(limit) as RecentMessage[];
}

export function saveSummary(db: DatabaseSync, id: string, summary: string, now: number): void {
  db.prepare("UPDATE sessions SET summary = ?, summarized_at = ? WHERE id = ?").run(summary, now, id);
}

export function shortTermMemory(db: DatabaseSync): SummarizedSession[] {
  return db
    .prepare(
      `SELECT id, topic, summarized_at AS closedAt, summary FROM sessions
       WHERE summary IS NOT NULL
       ORDER BY summarized_at DESC`,
    )
    .all() as SummarizedSession[];
}

export function describeSummaries(sessions: SummarizedSession[]): string {
  return sessions
    .map(({ topic, closedAt, summary }) => `### ${topic} (${new Date(closedAt).toLocaleString()})\n\n${summary}`)
    .join("\n\n");
}

export function forgetSummaries(db: DatabaseSync, sessions: SummarizedSession[]): void {
  const forget = db.prepare("UPDATE sessions SET summary = NULL WHERE id = ?");
  for (const { id } of sessions) forget.run(id);
}
