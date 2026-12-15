import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface StoredResponse {
  status: number;
  contentType: string | null;
  body: string;
}

export type GuardOutcome =
  | { kind: "performed"; response: StoredResponse }
  | { kind: "repeat"; response: StoredResponse }
  | { kind: "repeat-new-body"; response: StoredResponse };

interface WebhookIdRow {
  body_sha256: string;
  state: "in_progress" | "done";
  response_status: number | null;
  response_content_type: string | null;
  response_body: string | null;
}

/**
 * The `webhook-id` rule (ADR 0005). Each verified call's id is recorded with a hash of its
 * raw body. A repeat with the same body performs nothing again and gets the stored result, or
 * waits for the attempt still running. A repeat with a different body (Sim Hours' retries re-sign
 * and may re-frame the call) is never refused: it is handled again, unrecorded, and the tool's own
 * key (`order_id`, `request_id`) returns the first result.
 *
 * A record left `in_progress` by a crash has no result to return and no attempt to wait for,
 * so the next repeat performs the call; the tools behind the front door are idempotent
 * on their own keys (`order_id`, `request_id`).
 */
export class WebhookIdGuard {
  readonly #db: DatabaseSync;
  readonly #inFlight = new Map<string, Promise<StoredResponse>>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  async run(webhookId: string, rawBody: Uint8Array, perform: () => Promise<StoredResponse>): Promise<GuardOutcome> {
    const bodyHash = createHash("sha256").update(rawBody).digest("hex");
    const row = this.#db
      .prepare(
        `SELECT body_sha256, state, response_status, response_content_type, response_body
           FROM webhook_ids WHERE webhook_id = ?`,
      )
      .get(webhookId) as WebhookIdRow | undefined;

    if (row) {
      if (row.body_sha256 !== bodyHash) return { kind: "repeat-new-body", response: await perform() };
      if (row.state === "done") return { kind: "repeat", response: storedFrom(row) };
      const running = this.#inFlight.get(webhookId);
      if (running) return { kind: "repeat", response: await running };
      // Orphaned by a crash: fall through and perform it.
    } else {
      this.#db
        .prepare(
          `INSERT INTO webhook_ids (webhook_id, body_sha256, state, received_at)
           VALUES (?, ?, 'in_progress', ?)`,
        )
        .run(webhookId, bodyHash, new Date().toISOString());
    }

    const attempt = this.#perform(webhookId, perform);
    this.#inFlight.set(webhookId, attempt);
    try {
      return { kind: "performed", response: await attempt };
    } finally {
      this.#inFlight.delete(webhookId);
    }
  }

  async #perform(webhookId: string, perform: () => Promise<StoredResponse>): Promise<StoredResponse> {
    let response: StoredResponse;
    try {
      response = await perform();
    } catch (err) {
      // Nothing to answer from: let a retry perform the call again.
      this.#db.prepare("DELETE FROM webhook_ids WHERE webhook_id = ?").run(webhookId);
      throw err;
    }
    this.#db
      .prepare(
        `UPDATE webhook_ids
            SET state = 'done', response_status = ?, response_content_type = ?, response_body = ?, completed_at = ?
          WHERE webhook_id = ?`,
      )
      .run(response.status, response.contentType, response.body, new Date().toISOString(), webhookId);
    return response;
  }
}

function storedFrom(row: WebhookIdRow): StoredResponse {
  return {
    status: row.response_status ?? 500,
    contentType: row.response_content_type,
    body: row.response_body ?? "",
  };
}
