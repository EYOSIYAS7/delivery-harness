import { ensureTable } from "../state-tables.js";
import type { DatabaseSync } from "node:sqlite";

/**
 * Versions of each product and the live pointer per product, in the harness state store.
 * A version is named `1.0.0` for a product's first, then `1.1.0`, `1.2.0`, … in the order its order
 * first reached deploy (Factory contract v1 names versions as strings like "1.0.0").
 */
export class VersionStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    ensureTable(
      db,
      "versions",
      `CREATE TABLE versions (
        product_id  TEXT NOT NULL,
        version     TEXT NOT NULL,
        number      INTEGER NOT NULL,
        order_id    TEXT NOT NULL,
        commit_sha  TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        product_dir TEXT,
        PRIMARY KEY (product_id, version),
        UNIQUE (product_id, order_id)
      )`,
    );
    ensureTable(
      db,
      "live_versions",
      `CREATE TABLE live_versions (
        product_id  TEXT PRIMARY KEY,
        version     TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
    );
  }

  /** The version a product's order was given, if it has reached deploy. */
  versionOf(productId: string, orderId: string): string | undefined {
    const row = this.#db.prepare("SELECT version FROM versions WHERE product_id = ? AND order_id = ?").get(productId, orderId) as
      | { version: string }
      | undefined;
    return row?.version;
  }

  /** The version an order builds: the one it was given before (after a restart), else the product's next. */
  versionFor(productId: string, orderId: string, commit: string): string {
    const known = this.versionOf(productId, orderId);
    if (known) return known;
    const { next } = this.#db
      .prepare("SELECT COALESCE(MAX(number), 0) + 1 AS next FROM versions WHERE product_id = ?")
      .get(productId) as { next: number };
    const version = versionName(next);
    this.#db
      .prepare("INSERT INTO versions (product_id, version, number, order_id, commit_sha, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(productId, version, next, orderId, commit, new Date().toISOString());
    return version;
  }

  /** The commit a version was released at. */
  commitOf(productId: string, version: string): string | undefined {
    const row = this.#db.prepare("SELECT commit_sha FROM versions WHERE product_id = ? AND version = ?").get(productId, version) as { commit_sha: string } | undefined;
    return row?.commit_sha;
  }

  /** Where a built version's code is checked out (its product repository at its commit), when it is a built product. */
  setProductDir(productId: string, version: string, dir: string): void {
    this.#db.prepare("UPDATE versions SET product_dir = ? WHERE product_id = ? AND version = ?").run(dir, productId, version);
  }

  /** The checkout a built version runs from; undefined for the reference desk's versions. */
  productDir(productId: string, version: string): string | undefined {
    const row = this.#db.prepare("SELECT product_dir FROM versions WHERE product_id = ? AND version = ?").get(productId, version) as
      | { product_dir: string | null }
      | undefined;
    return row?.product_dir ?? undefined;
  }

  live(productId: string): string | undefined {
    const row = this.#db.prepare("SELECT version FROM live_versions WHERE product_id = ?").get(productId) as
      | { version: string }
      | undefined;
    return row?.version;
  }

  /** Every product's live version, for starting them again after a restart. */
  allLive(): Array<{ productId: string; version: string }> {
    const rows = this.#db.prepare("SELECT product_id, version FROM live_versions ORDER BY product_id").all() as unknown as Array<{
      product_id: string;
      version: string;
    }>;
    return rows.map((r) => ({ productId: r.product_id, version: r.version }));
  }

  /** Point the product's live pointer at a version, or clear it. */
  setLive(productId: string, version: string | undefined): void {
    if (version === undefined) {
      this.#db.prepare("DELETE FROM live_versions WHERE product_id = ?").run(productId);
      return;
    }
    this.#db
      .prepare(
        `INSERT INTO live_versions (product_id, version, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (product_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
      )
      .run(productId, version, new Date().toISOString());
  }
}

/** The name of a product's n-th version (n from 1): `1.0.0`, `1.1.0`, `1.2.0`, … */
export function versionName(n: number): string {
  return `1.${n - 1}.0`;
}
