import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * The product store (ADR 0002): one SQLite file per product, opened by every version of it.
 * Ticket claims, ticket decisions, pending approvals and pending jobs arrive with tickets 06–09;
 * for now each version records that it opened the store. Changes to its shape must be ones that
 * an older version still running beside a newer one tolerates.
 */
export function openProductStore(path: string, version: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS desk_versions (
      version         TEXT PRIMARY KEY,
      first_opened_at TEXT NOT NULL,
      last_opened_at  TEXT NOT NULL
    );
  `);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO desk_versions (version, first_opened_at, last_opened_at) VALUES (?, ?, ?)
       ON CONFLICT (version) DO UPDATE SET last_opened_at = excluded.last_opened_at`,
  ).run(version, now, now);
  return db;
}
