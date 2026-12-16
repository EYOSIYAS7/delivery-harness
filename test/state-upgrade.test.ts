// The harness store upgrades a database written before state was scoped per run (ADR 0007).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { OrderStore } from "../src/orders/order-store.js";
import { VersionStore } from "../src/versions/version-store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function oldDatabase(): DatabaseSync {
  const dir = mkdtempSync(join(tmpdir(), "harness-upgrade-"));
  dirs.push(dir);
  const db = new DatabaseSync(join(dir, "harness.db"));
  db.exec(`
    CREATE TABLE orders (
      order_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, product_id TEXT NOT NULL,
      client_name TEXT NOT NULL, request_text TEXT NOT NULL, virtual_now TEXT NOT NULL, world_json TEXT NOT NULL,
      state TEXT NOT NULL, stage TEXT, note TEXT NOT NULL, release_json TEXT, received_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    INSERT INTO orders VALUES ('check-order-1', 'run_old', 'new_product', 'shop-old', 'Shop', 'Build it', '2026-01-05T09:00:00Z',
      '{"mcp_url":"https://w","factory_token":"f","app_token":"a","expires_at":"x"}', 'failed', NULL, 'old', NULL,
      '2026-12-16T07:00:00Z', '2026-12-16T07:00:00Z');
    CREATE TABLE versions (
      product_id TEXT NOT NULL, version TEXT NOT NULL, number INTEGER NOT NULL, order_id TEXT NOT NULL UNIQUE,
      commit_sha TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (product_id, version)
    );
    INSERT INTO versions VALUES ('shop-old', '1.0.0', 1, 'check-order-1', 'abc', '2026-12-16T07:00:00Z');
  `);
  return db;
}

const newOrder = {
  order_id: "check-order-1",
  run_id: "run_new",
  kind: "new_product" as const,
  client_name: "Shop",
  request_text: "Build it",
  virtual_now: "2026-01-05T09:00:00Z",
  world: { mcp_url: "https://w", factory_token: "f", app_token: "a", expires_at: "x" },
};

describe("a database from before per-run state", () => {
  it("keeps the old orders and takes the same order_id from a new run as a new order", () => {
    const store = new OrderStore(oldDatabase());
    expect(store.insertIfNew(newOrder, "shop-new")).toBe(true);
    expect(store.get("check-order-1")).toMatchObject({ runId: "run_new", productId: "shop-new", state: "queued" });
    expect(store.insertIfNew(newOrder, "shop-new")).toBe(false);
  });

  it("gives the same order_id a version in a new product", () => {
    const db = oldDatabase();
    const versions = new VersionStore(db);
    expect(versions.versionFor("shop-new", "check-order-1", "def")).toBe("1.0.0");
    expect(versions.versionFor("shop-old", "check-order-1", "abc")).toBe("1.0.0");
    const rows = db.prepare("SELECT product_id, commit_sha FROM versions ORDER BY product_id").all();
    expect(rows).toEqual([
      { product_id: "shop-new", commit_sha: "def" },
      { product_id: "shop-old", commit_sha: "abc" },
    ]);
  });
});
