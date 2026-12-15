import type { Records } from "./records.js";

/** A webhook envelope `{type, timestamp, data}`, read leniently; the event id is `approval_id` or `refund_id`. */
export interface WebhookEvent {
  type: string | null;
  eventId: string | null;
  data: unknown;
}

export function parseEnvelope(envelope: unknown): WebhookEvent {
  if (!envelope || typeof envelope !== "object") return { type: null, eventId: null, data: null };
  const e = envelope as { type?: unknown; data?: unknown };
  const data = e.data && typeof e.data === "object" ? (e.data as Record<string, unknown>) : {};
  const id = [data.approval_id, data.refund_id, data.event_id].find((v): v is string => typeof v === "string");
  return { type: typeof e.type === "string" ? e.type : null, eventId: id ?? null, data: e.data ?? null };
}

export function parseRawEnvelope(rawBody: Uint8Array): WebhookEvent {
  try {
    return parseEnvelope(JSON.parse(Buffer.from(rawBody).toString("utf8")));
  } catch {
    return { type: null, eventId: null, data: null };
  }
}

/**
 * Record one verified webhook to the app. Acting on it (approvals, settlements) is ticket 08; until then the
 * app acknowledges and records each one, whichever transport carried it.
 */
export function recordWebhook(records: Records, log: (line: string) => void, productId: string, webhookId: string, event: WebhookEvent): void {
  records.appendWebhook(productId, {
    received_at: new Date().toISOString(),
    product_id: productId,
    webhook_id: webhookId,
    type: event.type,
    event_id: event.eventId,
    data: event.data,
  });
  log(`webhook ${productId}: ${event.type ?? "unknown type"} ${webhookId} recorded`);
}
