import type { DatabaseSync } from "node:sqlite";

/**
 * Create a state table, or bring one written by an older harness up to `createSql` (ADR 0007).
 * When the stored definition differs, the old table is renamed, the new one created, every row the new
 * keys allow copied across (columns both share), and the old table dropped, all in one transaction.
 * `createSql` must start `CREATE TABLE <name> (`.
 */
export function ensureTable(db: DatabaseSync, name: string, createSql: string): void {
  const stored = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
    | { sql: string }
    | undefined;
  if (!stored) {
    db.exec(createSql);
    return;
  }
  if (normalise(stored.sql) === normalise(createSql)) return;

  const old = `${name}_before_upgrade`;
  db.exec("BEGIN");
  try {
    db.exec(`DROP TABLE IF EXISTS ${old}; ALTER TABLE ${name} RENAME TO ${old};`);
    db.exec(createSql);
    const columns = (table: string) =>
      new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
    const before = columns(old);
    const shared = [...columns(name)].filter((c) => before.has(c)).join(", ");
    db.exec(`INSERT OR IGNORE INTO ${name} (${shared}) SELECT ${shared} FROM ${old}; DROP TABLE ${old};`);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function normalise(sql: string): string {
  return sql.replace(/\s+/g, " ").replace(/ IF NOT EXISTS/i, "").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
}
