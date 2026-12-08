import { DatabaseSync } from "node:sqlite";

const migrations = [
  `CREATE TABLE IF NOT EXISTS events (
     id INTEGER PRIMARY KEY,
     type TEXT NOT NULL,
     payload TEXT NOT NULL,
     status TEXT NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0,
     session_id TEXT,
     topic TEXT,
     result TEXT,
     error TEXT,
     created_at INTEGER NOT NULL,
     started_at INTEGER,
     finished_at INTEGER
   );
   CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY,
     topic TEXT NOT NULL,
     last_event_id INTEGER NOT NULL,
     last_active_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS timers (
     id INTEGER PRIMARY KEY,
     name TEXT UNIQUE NOT NULL,
     kind TEXT NOT NULL,
     spec TEXT NOT NULL,
     payload TEXT NOT NULL,
     due_at INTEGER NOT NULL,
     status TEXT NOT NULL
   )`,
  `ALTER TABLE sessions ADD COLUMN summary TEXT;
   ALTER TABLE sessions ADD COLUMN summarized_at INTEGER`,
  "ALTER TABLE sessions ADD COLUMN context TEXT NOT NULL DEFAULT ''",
  "CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE sessions ADD COLUMN folder TEXT NOT NULL DEFAULT ''",
  `ALTER TABLE events ADD COLUMN step TEXT NOT NULL DEFAULT 'agent';
   ALTER TABLE events ADD COLUMN command_output TEXT;
   UPDATE events SET command_output = result, result = NULL WHERE status IN ('pending', 'running');
   UPDATE events SET step = 'command'
   WHERE status IN ('pending', 'running') AND command_output IS NULL
     AND type = 'timer.fired' AND json_extract(payload, '$.command') IS NOT NULL`,
  (db: DatabaseSync) => {
    const columns = db.prepare("PRAGMA table_info(events)").all();
    if (columns.some(({ name }) => name === "command_output")) {
      db.exec("ALTER TABLE events RENAME COLUMN command_output TO handoff");
    }
    db.exec("DELETE FROM kv WHERE key LIKE 'watermark:%'");
  },
  function forgetSummariesAlreadyInLongTermMemory(db: DatabaseSync) {
    db.exec("UPDATE sessions SET summary = NULL");
  },
  "ALTER TABLE events ADD COLUMN run_at INTEGER",
  `CREATE VIEW messages AS
     SELECT id AS eventId, session_id AS sessionId, created_at AS at, 'user' AS role,
            json_extract(payload, '$.text') AS text FROM events WHERE type = 'user.message'
     UNION ALL
     SELECT id, COALESCE(json_extract(payload, '$.origin'), json_extract(payload, '$.sessionId'), session_id),
            finished_at, 'assistant', COALESCE(error, result)
     FROM events WHERE type IN ('user.message','task.script','task.background') AND status IN ('done','failed')`,
  `CREATE TABLE cards (
     id INTEGER PRIMARY KEY,
     title TEXT NOT NULL,
     description TEXT NOT NULL,
     column_name TEXT NOT NULL,
     holder TEXT UNIQUE,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE card_tags (
     card_id INTEGER NOT NULL REFERENCES cards (id),
     tag TEXT NOT NULL,
     PRIMARY KEY (card_id, tag)
   );
   CREATE TABLE card_history (
     id INTEGER PRIMARY KEY,
     card_id INTEGER NOT NULL REFERENCES cards (id),
     at INTEGER NOT NULL,
     actor TEXT NOT NULL,
     change TEXT NOT NULL
   )`,
  `ALTER TABLE sessions DROP COLUMN last_event_id;
   ALTER TABLE sessions DROP COLUMN last_active_at`,
  `CREATE TABLE card_columns (
     card_id INTEGER PRIMARY KEY REFERENCES cards (id),
     column_name TEXT NOT NULL
   );
   INSERT INTO card_columns (card_id, column_name) SELECT id, column_name FROM cards;
   CREATE TABLE claims (
     id INTEGER PRIMARY KEY,
     card_id INTEGER NOT NULL REFERENCES cards (id),
     worker TEXT NOT NULL,
     session_id TEXT NOT NULL,
     token TEXT UNIQUE NOT NULL,
     handoff_to TEXT,
     handoff_summary TEXT,
     released_at INTEGER
   );
   CREATE UNIQUE INDEX one_claim_per_card ON claims (card_id) WHERE released_at IS NULL;
   CREATE UNIQUE INDEX one_claim_per_worker ON claims (worker) WHERE released_at IS NULL;
   CREATE TABLE claim_runs (
     id INTEGER PRIMARY KEY,
     claim_id INTEGER NOT NULL REFERENCES claims (id),
     started_at INTEGER NOT NULL,
     error TEXT
   );
   CREATE TABLE cards_without_placement (
     id INTEGER PRIMARY KEY,
     title TEXT NOT NULL,
     description TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   INSERT INTO cards_without_placement SELECT id, title, description, created_at FROM cards;
   DROP TABLE cards;
   ALTER TABLE cards_without_placement RENAME TO cards`,
  "ALTER TABLE cards ADD COLUMN session_id TEXT",
  `DROP VIEW messages;
   CREATE VIEW messages AS
     SELECT id AS eventId, session_id AS sessionId, created_at AS at, 'user' AS role,
            json_extract(payload, '$.text') AS text FROM events WHERE type = 'user.message'
     UNION ALL
     SELECT id, COALESCE(json_extract(payload, '$.origin'), json_extract(payload, '$.sessionId'), session_id),
            finished_at, 'assistant', COALESCE(error, result)
     FROM events WHERE type IN ('user.message','task.script','task.background','card.question') AND status IN ('done','failed')`,
  `CREATE TABLE card_comments (
     id INTEGER PRIMARY KEY,
     card_id INTEGER NOT NULL REFERENCES cards (id),
     at INTEGER NOT NULL,
     author TEXT NOT NULL,
     text TEXT NOT NULL
   );
   INSERT INTO card_comments (card_id, at, author, text)
     SELECT card_id, at, actor, json_extract(change, '$.text') FROM card_history
     WHERE json_extract(change, '$.type') = 'commented' ORDER BY id;
   DELETE FROM card_history WHERE json_extract(change, '$.type') = 'commented'`,
  `DROP VIEW messages;
   CREATE VIEW messages AS
     SELECT id AS eventId, session_id AS sessionId, created_at AS at, 'user' AS role,
            json_extract(payload, '$.text') AS text FROM events WHERE type = 'user.message'
     UNION ALL
     SELECT id, COALESCE(json_extract(payload, '$.origin'), json_extract(payload, '$.sessionId'), session_id),
            finished_at, 'assistant', COALESCE(error, result)
     FROM events WHERE type IN ('user.message','task.script','task.background','card.question','card.report') AND status IN ('done','failed')`,
  `UPDATE events SET type = 'card.report', payload = json_set(json_remove(payload, '$.helpTag'),
     '$.column', (SELECT column_name FROM card_columns WHERE card_id = json_extract(events.payload, '$.cardId')),
     '$.takenFrom', (SELECT column_name FROM card_columns WHERE card_id = json_extract(events.payload, '$.cardId')),
     '$.summary', 'A worker commented a question for the user',
     '$.waitsForUser', json('true'))
   WHERE type = 'card.question';
   DROP VIEW messages;
   CREATE VIEW messages AS
     SELECT id AS eventId, session_id AS sessionId, created_at AS at, 'user' AS role,
            json_extract(payload, '$.text') AS text FROM events WHERE type = 'user.message'
     UNION ALL
     SELECT id, COALESCE(json_extract(payload, '$.origin'), json_extract(payload, '$.sessionId'), session_id),
            finished_at, 'assistant', COALESCE(error, result)
     FROM events WHERE type IN ('user.message','task.script','task.background','card.report') AND status IN ('done','failed')`,
  "ALTER TABLE sessions ADD COLUMN model TEXT",
  `CREATE TABLE card_routes (
     card_id INTEGER PRIMARY KEY REFERENCES cards (id),
     column_name TEXT NOT NULL,
     workers TEXT NOT NULL
   )`,
  `DROP VIEW messages;
   CREATE VIEW messages AS
     SELECT id AS eventId, session_id AS sessionId, created_at AS at, 'user' AS role,
            json_extract(payload, '$.text') AS text FROM events WHERE type = 'user.message'
     UNION ALL
     SELECT id, COALESCE(json_extract(payload, '$.origin'), json_extract(payload, '$.sessionId'), session_id),
            finished_at, 'assistant', COALESCE(error, result)
     FROM events WHERE (type IN ('user.message','task.script','task.background','card.report')
                        OR type = 'timer.fired' AND json_extract(payload, '$.notify'))
                   AND status IN ('done','failed')`,
];

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 5000 });
  const applied = db.prepare("PRAGMA user_version").get()?.user_version as number;
  db.exec("PRAGMA foreign_keys = OFF");
  migrations.slice(applied).forEach((migration, index) => {
    db.exec("BEGIN");
    try {
      if (typeof migration === "string") db.exec(migration);
      else migration(db);
      const broken = db.prepare("PRAGMA foreign_key_check").get();
      if (broken) throw new Error(`Migration ${applied + index + 1} left ${broken.table} pointing at a missing ${broken.parent}`);
      db.exec(`PRAGMA user_version = ${applied + index + 1}; COMMIT`);
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  });
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
