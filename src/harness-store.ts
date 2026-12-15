import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The harness state store: one SQLite file for everything the front door must remember. */
export function openHarnessStore(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_ids (
      webhook_id            TEXT PRIMARY KEY,
      body_sha256           TEXT NOT NULL,
      state                 TEXT NOT NULL CHECK (state IN ('in_progress', 'done')),
      response_status       INTEGER,
      response_content_type TEXT,
      response_body         TEXT,
      received_at           TEXT NOT NULL,
      completed_at          TEXT
    );
  `);
  return db;
}
