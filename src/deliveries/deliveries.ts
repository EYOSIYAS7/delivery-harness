import { ensureTable } from "../state-tables.js";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import type { DeliveryLine, Records } from "../records.js";
import type { DeskProcesses } from "../versions/desk-processes.js";
import type { VersionStore } from "../versions/version-store.js";

/** How long the live version has to answer one delivery. Halden Trail allows 120 s, the contract's default is 60 s. */
const DESK_TIMEOUT_MS = 50_000;
const MAX_SUMMARY = 2000;

export const DELIVERY_STATUSES = ["handled", "deferred", "rejected"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** `deliver`'s input (Factory contract v1). */
export const deliverInputSchema = z.looseObject({
  product_id: z.string(),
  request_id: z.string().min(1),
  kind: z.string(),
  virtual_now: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type DeliverInput = z.infer<typeof deliverInputSchema>;

export const deliverAnswerSchema = z.object({
  request_id: z.string(),
  status: z.enum(DELIVERY_STATUSES),
  served_by_version: z.string().optional(),
  summary: z.string().max(MAX_SUMMARY).optional(),
});
export type DeliverAnswer = z.infer<typeof deliverAnswerSchema>;

/** What a desk version answers on `POST /deliver`. */
const deskAnswerSchema = z.object({ status: z.enum(DELIVERY_STATUSES), summary: z.string() });

export interface DeliveriesOptions {
  db: DatabaseSync;
  versions: VersionStore;
  desks: DeskProcesses;
  log: (line: string) => void;
  /** Where every delivery is appended to its run's delivery file. */
  records?: Records;
}

/**
 * Deliveries: each `request_id` of a product is routed at most once to the product's live version, and its first
 * answer is stored in the harness store. The same `request_id` again gets the stored answer; one that
 * arrives while the first attempt runs waits for it. An attempt that fails before answering stores
 * nothing, so a retry routes again (ticket 09 brings pending jobs for that).
 */
export class Deliveries {
  readonly #options: DeliveriesOptions;
  readonly #inFlight = new Map<string, Promise<DeliverAnswer>>();

  constructor(options: DeliveriesOptions) {
    this.#options = options;
    ensureTable(
      options.db,
      "deliveries",
      `CREATE TABLE deliveries (
        request_id   TEXT NOT NULL,
        product_id   TEXT NOT NULL,
        kind         TEXT NOT NULL,
        virtual_now  TEXT NOT NULL,
        answer_json  TEXT NOT NULL,
        received_at  TEXT NOT NULL,
        PRIMARY KEY (product_id, request_id)
      )`,
    );
  }

  async deliver(input: DeliverInput): Promise<DeliverAnswer> {
    // Per product, so per run: Sim Hours reuses request ids across runs of a scenario (ADR 0007).
    const key = `${input.product_id}\n${input.request_id}`;
    const stored = this.#stored(input.product_id, input.request_id);
    if (stored) {
      this.#options.log(`deliver ${input.request_id}: repeat, answered from storage`);
      return this.#record(input, stored, "stored");
    }
    const running = this.#inFlight.get(key);
    if (running) {
      this.#options.log(`deliver ${input.request_id}: repeat while the first attempt runs; waiting for it`);
      return this.#record(input, await running, "waited");
    }
    const attempt = this.#route(input).then((answer) => {
      this.#store(input, answer);
      return answer;
    });
    this.#inFlight.set(key, attempt);
    try {
      return this.#record(input, await attempt, "routed");
    } catch (err) {
      this.#line(input, { served_by_version: null, status: "error" }, "failed");
      throw err;
    } finally {
      this.#inFlight.delete(key);
    }
  }

  /**
   * Hand an app event (an `approval.decided` webhook) to the product's live version. The webhook is
   * acknowledged at once (Sim Hours wants 2xx within 10 s); the desk settles it in the background and
   * deduplicates it itself (on the approval), so a retried or duplicate webhook changes nothing.
   */
  forwardEvent(productId: string, event: { type: string | null; data: unknown; webhookId: string }): void {
    const { versions, desks, log } = this.#options;
    const version = versions.live(productId);
    const url = version && desks.url(productId, version);
    if (!version || !url) {
      log(`webhook ${productId}: ${event.type ?? "event"} not handed on, no live version is running`);
      return;
    }
    fetch(`${url}/event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: event.type ?? "", data: event.data ?? {}, webhook_id: event.webhookId }),
      signal: AbortSignal.timeout(DESK_TIMEOUT_MS),
    })
      .then(async (response) => {
        const answer = (await response.json().catch(() => ({}))) as { status?: string; summary?: string; error?: string };
        log(`webhook ${productId}: ${event.type ?? "event"} ${event.webhookId} → ${version}: ${answer.status ?? response.status} ${answer.summary ?? answer.error ?? ""}`.slice(0, 600));
      })
      .catch((err: unknown) => log(`webhook ${productId}: ${event.type ?? "event"} ${event.webhookId} → ${version} failed (${errorMessage(err)})`));
  }

  #record(input: DeliverInput, answer: DeliverAnswer, answered: DeliveryLine["answered"]): DeliverAnswer {
    this.#line(input, { served_by_version: answer.served_by_version ?? null, status: answer.status }, answered);
    return answer;
  }

  #line(input: DeliverInput, result: { served_by_version: string | null; status: string }, answered: DeliveryLine["answered"]): void {
    try {
      this.#options.records?.appendDelivery(input.product_id, {
        at: new Date().toISOString(),
        request_id: input.request_id,
        kind: input.kind,
        virtual_now: input.virtual_now,
        ...result,
        answered,
      });
    } catch (err) {
      this.#options.log(`deliver ${input.request_id}: could not append to the delivery file (${errorMessage(err)})`);
    }
  }

  async #route(input: DeliverInput): Promise<DeliverAnswer> {
    const { versions, desks, log } = this.#options;
    const version = versions.live(input.product_id);
    if (!version) {
      log(`deliver ${input.request_id}: rejected, product ${input.product_id} has no live version`);
      return rejected(input, `No live version of product ${input.product_id}: the harness built no such product, or it is not live yet.`);
    }
    const url = desks.url(input.product_id, version);
    if (!url) throw new Error(`live version ${version} of ${input.product_id} is not running`);

    log(`deliver ${input.request_id}: routed to ${input.product_id} ${version}`);
    let response: Response;
    try {
      response = await fetch(`${url}/deliver`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(DESK_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`version ${version} did not answer: ${errorMessage(err)}`);
    }
    const parsed = deskAnswerSchema.safeParse(await response.json().catch(() => undefined));
    if (response.status !== 200 || !parsed.success) throw new Error(`version ${version} answered ${response.status} with no delivery answer`);
    return {
      request_id: input.request_id,
      status: parsed.data.status,
      served_by_version: version,
      summary: parsed.data.summary.slice(0, MAX_SUMMARY),
    };
  }

  #stored(productId: string, requestId: string): DeliverAnswer | undefined {
    const row = this.#options.db
      .prepare("SELECT answer_json FROM deliveries WHERE product_id = ? AND request_id = ?")
      .get(productId, requestId) as
      | { answer_json: string }
      | undefined;
    return row && (JSON.parse(row.answer_json) as DeliverAnswer);
  }

  #store(input: DeliverInput, answer: DeliverAnswer): void {
    this.#options.db
      .prepare(
        `INSERT OR IGNORE INTO deliveries (request_id, product_id, kind, virtual_now, answer_json, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.request_id, input.product_id, input.kind, input.virtual_now, JSON.stringify(answer), new Date().toISOString());
  }
}

function rejected(input: DeliverInput, summary: string): DeliverAnswer {
  return { request_id: input.request_id, status: "rejected", summary };
}
