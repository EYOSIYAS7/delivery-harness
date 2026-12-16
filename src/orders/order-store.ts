import { ensureTable } from "../state-tables.js";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const ORDER_STATES = ["queued", "discovering", "building", "testing", "deploying", "live", "failed"] as const;
export type OrderState = (typeof ORDER_STATES)[number];

/** `submit_order`'s input (Factory contract v1). Extra fields are kept, so a later contract revision does not break it. */
export const submitOrderInputSchema = z.looseObject({
  order_id: z.string().min(1),
  run_id: z.string(),
  kind: z.enum(["new_product", "change"]),
  product_id: z.string().optional(),
  client_name: z.string(),
  request_text: z.string(),
  world: z.looseObject({
    mcp_url: z.string(),
    factory_token: z.string(),
    app_token: z.string(),
    /** Signs the world's webhooks to the app's `webhook_url`. Never logged. */
    webhook_secret: z.string().optional(),
    inbound_url: z.string().optional(),
    inbound_secret: z.string().optional(),
    expires_at: z.string(),
  }),
  virtual_now: z.string(),
  model_gateway: z.unknown().optional(),
});
export type SubmitOrderInput = z.infer<typeof submitOrderInputSchema>;

export interface Order {
  orderId: string;
  runId: string;
  kind: "new_product" | "change";
  productId: string;
  clientName: string;
  requestText: string;
  virtualNow: string;
  /** World URL and both tokens. Kept only in the harness store (gitignored `workdir/`), never logged. */
  world: SubmitOrderInput["world"];
  state: OrderState;
  stage: string | null;
  note: string;
  release: unknown;
}

interface OrderRow {
  order_id: string;
  run_id: string;
  kind: "new_product" | "change";
  product_id: string;
  client_name: string;
  request_text: string;
  virtual_now: string;
  world_json: string;
  state: OrderState;
  stage: string | null;
  note: string;
  release_json: string | null;
}

/**
 * Orders keyed by `run_id` and `order_id`, in the harness state store (ADR 0007): Sim Hours sends the
 * same `order_id` on every run of a scenario, and each run is a new order.
 */
export class OrderStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    ensureTable(
      db,
      "orders",
      `CREATE TABLE orders (
        order_id      TEXT NOT NULL,
        run_id        TEXT NOT NULL,
        kind          TEXT NOT NULL,
        product_id    TEXT NOT NULL,
        client_name   TEXT NOT NULL,
        request_text  TEXT NOT NULL,
        virtual_now   TEXT NOT NULL,
        world_json    TEXT NOT NULL,
        state         TEXT NOT NULL,
        stage         TEXT,
        note          TEXT NOT NULL,
        release_json  TEXT,
        received_at   TEXT NOT NULL,
        updated_at    TEXT NOT NULL,
        PRIMARY KEY (run_id, order_id)
      )`,
    );
  }

  /** Record the order unless this run already sent its `order_id`. True when this call recorded it. */
  insertIfNew(input: SubmitOrderInput, productId: string): boolean {
    const now = new Date().toISOString();
    const result = this.#db
      .prepare(
        `INSERT OR IGNORE INTO orders
           (order_id, run_id, kind, product_id, client_name, request_text, virtual_now, world_json,
            state, stage, note, release_json, received_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, 'waiting to start', NULL, ?, ?)`,
      )
      .run(
        input.order_id,
        input.run_id,
        input.kind,
        productId,
        input.client_name,
        input.request_text,
        input.virtual_now,
        JSON.stringify(input.world),
        now,
        now,
      );
    return result.changes === 1;
  }

  /** The newest order of a product that carries a world webhook secret. */
  webhookSecretOf(productId: string): string | undefined {
    const rows = this.#db
      .prepare("SELECT world_json FROM orders WHERE product_id = ? ORDER BY received_at DESC")
      .all(productId) as unknown as Array<{ world_json: string }>;
    for (const row of rows) {
      const secret = (JSON.parse(row.world_json) as Order["world"]).webhook_secret;
      if (secret) return secret;
    }
    return undefined;
  }

  /** The live world of a product's newest order: its MCP URL and the **app** token. */
  liveWorldOf(productId: string): { url: string; token: string } | undefined {
    const row = this.#db
      .prepare("SELECT world_json FROM orders WHERE product_id = ? ORDER BY received_at DESC, rowid DESC LIMIT 1")
      .get(productId) as { world_json: string } | undefined;
    if (!row) return undefined;
    const world = JSON.parse(row.world_json) as Order["world"];
    return { url: world.mcp_url, token: world.app_token };
  }

  /** The product a run's orders belong to. */
  productOfRun(runId: string): string | undefined {
    const row = this.#db.prepare("SELECT product_id FROM orders WHERE run_id = ? ORDER BY received_at LIMIT 1").get(runId) as
      | { product_id: string }
      | undefined;
    return row?.product_id;
  }

  /** The newest run's order with this id: `order_status` names only the `order_id`. */
  get(orderId: string): Order | undefined {
    const row = this.#db
      .prepare("SELECT * FROM orders WHERE order_id = ? ORDER BY received_at DESC, rowid DESC LIMIT 1")
      .get(orderId) as OrderRow | undefined;
    return row && fromRow(row);
  }

  /** One run's order. */
  getInRun(runId: string, orderId: string): Order | undefined {
    const row = this.#db.prepare("SELECT * FROM orders WHERE run_id = ? AND order_id = ?").get(runId, orderId) as
      | OrderRow
      | undefined;
    return row && fromRow(row);
  }

  /** Orders a restart must pick up again. */
  unfinished(): Order[] {
    const rows = this.#db
      .prepare("SELECT * FROM orders WHERE state NOT IN ('live', 'failed') ORDER BY received_at")
      .all() as unknown as OrderRow[];
    return rows.map(fromRow);
  }

  update(order: { runId: string; orderId: string }, change: { state: OrderState; stage: string | null; note: string; release?: unknown }): void {
    this.#db
      .prepare(
        `UPDATE orders SET state = ?, stage = ?, note = ?, release_json = COALESCE(?, release_json), updated_at = ?
          WHERE run_id = ? AND order_id = ?`,
      )
      .run(
        change.state,
        change.stage,
        change.note,
        change.release === undefined ? null : JSON.stringify(change.release),
        new Date().toISOString(),
        order.runId,
        order.orderId,
      );
  }
}

function fromRow(row: OrderRow): Order {
  return {
    orderId: row.order_id,
    runId: row.run_id,
    kind: row.kind,
    productId: row.product_id,
    clientName: row.client_name,
    requestText: row.request_text,
    virtualNow: row.virtual_now,
    world: JSON.parse(row.world_json) as Order["world"],
    state: row.state,
    stage: row.stage,
    note: row.note,
    release: row.release_json === null ? null : JSON.parse(row.release_json),
  };
}
