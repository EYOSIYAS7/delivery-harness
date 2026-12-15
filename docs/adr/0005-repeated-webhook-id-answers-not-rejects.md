# A repeated webhook-id with the same body is answered from storage, not rejected (amended: a different body is handled again)

Sim Hours signs calls with Standard Webhooks and asks harnesses to reject repeated `webhook-id`s, but under that convention a retry of the same message reuses its id, and `deliver` is retried once when slow. The front door stores each `webhook-id` with a hash of its body: a repeat with a different body is rejected as a replay; a repeat with the same body performs nothing again and returns the stored (or in-flight) result. This keeps replay protection without turning a legitimate retry into a missed delivery.

## Consequences

Only a call that completed has a stored result. If the harness dies while a call is in progress, or the call fails before producing an answer, a repeat of that `webhook-id` performs the call again rather than being refused or left unanswered. This is safe only because the tools behind the front door are idempotent on their own keys (`order_id` for orders, `request_id` for deliveries, deterministic idempotency keys for world calls); the `webhook-id` record is the first line of replay protection, not the guarantee of exactly once.

## Amended 2026-12-15: a different body is not refused either

Sim Hours' Dec 15 update: "A retry of deliver or submit_order re-sends the same webhook-id with a new timestamp and signature. Don't reject it. Treat it as a duplicate, don't act twice, and return the first result." It does not promise the body is byte-for-byte the same (an MCP client may give the retry a new JSON-RPC id), so refusing a repeat with a different body risked refusing a genuine retry.

Now a repeat with a different body is handled again, without recording it, and the tool's own key returns the first result: `submit_order` on `order_id`, `deliver` on `request_id`; `describe` and `order_status` change nothing. The front door logs it. This gives up the replay refusal, which protected little: forging a new body still needs the registration secret, and the stored-answer path for an identical body is unchanged.
