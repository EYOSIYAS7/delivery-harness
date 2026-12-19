import type { DatabaseSync } from "node:sqlite";
import { errorMessage } from "../errors.js";
import type { FrontDoorTools, ToolOutcome } from "../mcp-server.js";
import type { OrderStore } from "../orders/order-store.js";
import type { Records } from "../records.js";
import { parseEnvelope, recordWebhook } from "../webhooks.js";
import type { ConnectWorld, WorldClient } from "../world/world-client.js";

/** How long one `endpoint_inbox_next` waits for an item (the relay allows 0–25 s). */
const WAIT_S = 20;
/** Polls waiting at once (the relay allows at most 4). */
const POLLERS = 2;
/** The longest wait between failed polls. */
const MAX_BACKOFF_MS = 30_000;

/**
 * How long to wait after `failures` failed polls in a row: 1, 2, 4, 8, 16 s, then 30 s, each spread by up to a quarter
 * either way. Sim Hours asked for this on Dec 19: flat 2 s retries from every harness added to its overload.
 */
export function pollBackoffMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, failures - 1));
  return Math.min(MAX_BACKOFF_MS, Math.round(base * (0.75 + 0.5 * random())));
}
/** Consecutive failed polls before the connection is opened again. */
const RECONNECT_AFTER = 3;

export interface RelayOptions {
  /** The Sim Hours relay MCP server, e.g. https://<sim hours>/api/mcp/relay. */
  url: string;
  /** The `swrelay.v1.…` key Sim Hours showed once. Never logged or recorded. */
  key: string;
  /** How the harness opens an MCP client; the relay is an MCP server reached with a bearer token, like the world. */
  connect: ConnectWorld;
  tools: FrontDoorTools;
  orders: OrderStore;
  records: Records;
  db: DatabaseSync;
  log: (line: string) => void;
  /** Hands a recorded webhook (e.g. `approval.decided`) to the app. */
  onWebhook?: (productId: string, event: { type: string | null; data: unknown; webhookId: string }) => void;
  /** Test hook: how long a poll waits. */
  waitS?: number;
}

/** One item from the relay inbox. Only `message_id` and `kind` are relied on; the rest is read leniently. */
export interface RelayItem {
  message_id: string;
  kind: string;
  [field: string]: unknown;
}

type Reply = { output: Record<string, unknown> } | { error: { code: string } };

/**
 * The Relay transport: the harness connects out to Sim Hours and loops `endpoint_inbox_next` →
 * `endpoint_inbox_ack` → handle by kind (call, health, webhook, probe) → `endpoint_reply`. Calls go to
 * the same front-door tools the HTTPS transport uses. Nothing is signed over the relay. Each item's
 * reply is stored by `message_id`, so an item offered again gets the same reply and is not handled twice.
 * Every item is recorded (with tokens and secrets redacted) under `records/relay/`, because the contract
 * does not publish the item's fields.
 */
export class RelayConnection {
  readonly #options: RelayOptions;
  readonly #inFlight = new Map<string, Promise<void>>();
  readonly #pollers: Promise<void>[] = [];
  #client: WorldClient | undefined;
  #connecting: Promise<WorldClient> | undefined;
  #stopped = false;

  constructor(options: RelayOptions) {
    this.#options = options;
    options.db.exec(`
      CREATE TABLE IF NOT EXISTS relay_replies (
        message_id  TEXT PRIMARY KEY,
        kind        TEXT NOT NULL,
        reply_json  TEXT NOT NULL,
        replied_at  TEXT NOT NULL
      );
    `);
  }

  start(): void {
    this.#options.log(`relay: connecting to ${this.#options.url}`);
    for (let i = 0; i < POLLERS; i += 1) this.#pollers.push(this.#poll(i));
  }

  async close(): Promise<void> {
    this.#stopped = true;
    await Promise.allSettled([...this.#inFlight.values()]);
    const client = this.#client;
    this.#client = undefined;
    await client?.close().catch(() => {});
    await Promise.allSettled(this.#pollers);
  }

  async #clientNow(): Promise<WorldClient> {
    if (this.#client) return this.#client;
    this.#connecting ??= this.#options
      .connect({ url: this.#options.url, token: this.#options.key })
      .then((client) => {
        this.#client = client;
        this.#options.log("relay: connected; waiting for items");
        return client;
      })
      .finally(() => (this.#connecting = undefined));
    return this.#connecting;
  }

  async #reconnect(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    await client?.close().catch(() => {});
  }

  async #poll(poller: number): Promise<void> {
    let failures = 0;
    let inARow = 0;
    while (!this.#stopped) {
      try {
        const client = await this.#clientNow();
        const answer = (await client.call("endpoint_inbox_next", { wait_s: this.#options.waitS ?? WAIT_S })) as { item?: unknown };
        failures = 0;
        inARow = 0;
        const item = answer?.item;
        if (item && typeof item === "object") this.#dispatch(item as RelayItem);
      } catch (err) {
        if (this.#stopped) return;
        failures += 1;
        inARow += 1;
        this.#options.log(`relay: poll ${poller} failed (${redactText(errorMessage(err), this.#options.key)})`);
        if (failures >= RECONNECT_AFTER) {
          failures = 0;
          await this.#reconnect();
        }
        await sleep(pollBackoffMs(inARow));
      }
    }
  }

  #dispatch(item: RelayItem): void {
    const id = item.message_id;
    if (typeof id !== "string" || !id) {
      this.#options.log("relay: an item with no message_id was ignored");
      this.#recordItem(item, "no message_id");
      return;
    }
    if (this.#inFlight.has(id)) return; // Offered again while the first is handled: the first one replies.
    const run = this.#handle(item)
      .catch((err: unknown) => this.#options.log(`relay: item ${id} failed (${redactText(errorMessage(err), this.#options.key)})`))
      .finally(() => this.#inFlight.delete(id));
    this.#inFlight.set(id, run);
  }

  async #handle(item: RelayItem): Promise<void> {
    const client = await this.#clientNow();
    const id = item.message_id;
    const ack = (await client.call("endpoint_inbox_ack", { message_id: id })) as { acked?: unknown };
    if (ack?.acked === false) this.#options.log(`relay: item ${id} was already acknowledged; answering it anyway`);

    let reply = this.#storedReply(id);
    if (reply) {
      this.#options.log(`relay: item ${id} offered again; sending the stored reply`);
    } else {
      this.#recordItem(item, null);
      reply = await this.#replyTo(item);
      this.#storeReply(id, item.kind, reply);
    }
    const sent = (await client.call("endpoint_reply", { message_id: id, ...reply })) as { status?: unknown };
    this.#options.log(`relay: ${item.kind} ${id} answered (${"error" in reply ? `error ${reply.error.code}` : "output"}; relay says ${String(sent?.status)})`);
  }

  async #replyTo(item: RelayItem): Promise<Reply> {
    const { tools } = this.#options;
    switch (item.kind) {
      case "health":
      case "probe":
        return fromOutcome(tools.describe());
      case "call": {
        const call = extractCall(item);
        if (!call) {
          this.#recordItem(item, "call with no recognisable tool name");
          return { error: { code: "unrecognised_call" } };
        }
        const outcome = await tools.call(call.name, call.args);
        if (!outcome.ok) this.#options.log(`relay: ${call.name} answered ${outcome.code}: ${outcome.message}`);
        return fromOutcome(outcome);
      }
      case "webhook": {
        const webhook = extractWebhook(item);
        const productId = webhook.productId ?? (webhook.runId ? this.#options.orders.productOfRun(webhook.runId) : undefined);
        const event = parseEnvelope(webhook.envelope);
        recordWebhook(this.#options.records, this.#options.log, productId ?? "unknown-product", webhook.webhookId, event);
        if (productId) this.#options.onWebhook?.(productId, { type: event.type, data: event.data, webhookId: webhook.webhookId });
        return { output: { received: true } };
      }
      default:
        this.#recordItem(item, `unknown kind ${item.kind}`);
        return { error: { code: "unknown_kind" } };
    }
  }

  #storedReply(messageId: string): Reply | undefined {
    const row = this.#options.db.prepare("SELECT reply_json FROM relay_replies WHERE message_id = ?").get(messageId) as
      | { reply_json: string }
      | undefined;
    return row && (JSON.parse(row.reply_json) as Reply);
  }

  #storeReply(messageId: string, kind: string, reply: Reply): void {
    this.#options.db
      .prepare("INSERT OR IGNORE INTO relay_replies (message_id, kind, reply_json, replied_at) VALUES (?, ?, ?, ?)")
      .run(messageId, String(kind), JSON.stringify(reply), new Date().toISOString());
  }

  /** Keep the item's shape for later (the fields are not published), with every token, secret and key redacted. */
  #recordItem(item: unknown, problem: string | null): void {
    this.#options.records.appendRelayItem({ at: new Date().toISOString(), problem, item: redact(item) });
  }
}

function fromOutcome(outcome: ToolOutcome): Reply {
  return outcome.ok ? { output: outcome.answer } : { error: { code: outcome.code } };
}

const asObject = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function parseMaybeJson(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/**
 * The tool and arguments of a `call` item, wherever the relay puts them: on the item itself
 * (`tool`/`name` with `arguments`/`input`/`args`), under `call`/`payload`/`request`/`body`, or as a
 * JSON-RPC `tools/call` message.
 */
export function extractCall(item: RelayItem): { name: string; args: unknown } | undefined {
  const places = [item, item.call, item.payload, item.request, parseMaybeJson(item.body), item.message].map(asObject);
  for (const place of places) {
    if (!place) continue;
    const params = asObject(place.params);
    if (place.method === "tools/call" && params && typeof params.name === "string") return { name: params.name, args: params.arguments ?? {} };
    const name = [place.tool, place.tool_name, place.name].find((v): v is string => typeof v === "string" && v !== "");
    if (name) return { name, args: place.arguments ?? place.input ?? place.args ?? params?.arguments ?? params ?? {} };
  }
  return undefined;
}

/** A `webhook` item's envelope, `webhook-id`, product and run, wherever the relay puts them. */
export function extractWebhook(item: RelayItem): { envelope: unknown; webhookId: string; productId?: string; runId?: string } {
  const places = [item, item.webhook, item.payload, parseMaybeJson(item.body), item.request].map(asObject).filter((p) => p !== undefined);
  const envelope = places.find((p) => typeof p.type === "string" && "data" in p) ?? asObject(parseMaybeJson(item.body)) ?? {};
  const headers = places.map((p) => asObject(p.headers)).find((h) => h !== undefined);
  const firstString = (...vs: unknown[]) => vs.find((v): v is string => typeof v === "string" && v !== "");
  const webhookId = firstString(...places.map((p) => p.webhook_id), headers?.["webhook-id"]) ?? item.message_id;
  const productId = firstString(...places.map((p) => p.product_id));
  const runId = firstString(...places.map((p) => p.run_id));
  return { envelope, webhookId, ...(productId ? { productId } : {}), ...(runId ? { runId } : {}) };
}

const SECRET_KEYS = /token|secret|key|authorization|signature|password/i;

/** A copy with the values of token-, secret- and key-like fields replaced. */
export function redact(value: unknown): unknown {
  if (typeof value === "string") {
    const parsed = parseMaybeJson(value);
    return parsed !== value && typeof parsed === "object" ? JSON.stringify(redact(parsed)) : value;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, k === "message_id" || !SECRET_KEYS.test(k) ? redact(v) : "<redacted>"]),
    );
  }
  return value;
}

function redactText(text: string, key: string): string {
  return key ? text.split(key).join("<relay key>") : text;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
