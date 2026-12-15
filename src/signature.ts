import { Webhook, WebhookVerificationError } from "standardwebhooks";

export type SignatureCheck =
  | { ok: true; webhookId: string }
  | { ok: false; reason: string };

/**
 * Verifies a Standard Webhooks signature (`webhook-id`, `webhook-timestamp`,
 * `webhook-signature: v1,<base64>` over `id.timestamp.rawBody`, keyed with the
 * base64-decoded part of the `whsec_` secret). The library also refuses a timestamp
 * more than 300 s off this machine's clock.
 */
export function createSignatureVerifier(secret: string): (rawBody: Uint8Array, headers: Headers) => SignatureCheck {
  const webhook = new Webhook(secret);
  return (rawBody, headers) => {
    const webhookId = headers.get("webhook-id");
    const timestamp = headers.get("webhook-timestamp");
    const signature = headers.get("webhook-signature");
    if (!webhookId || !timestamp || !signature) return { ok: false, reason: "missing webhook headers" };
    try {
      webhook.verify(rawBody, {
        "webhook-id": webhookId,
        "webhook-timestamp": timestamp,
        "webhook-signature": signature,
      });
      return { ok: true, webhookId };
    } catch (err) {
      if (err instanceof WebhookVerificationError) return { ok: false, reason: err.message };
      throw err;
    }
  };
}
