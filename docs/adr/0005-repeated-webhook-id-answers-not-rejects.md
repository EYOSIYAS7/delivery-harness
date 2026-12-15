# A repeated webhook-id with the same body is answered from storage, not rejected

Sim Hours signs calls with Standard Webhooks and asks harnesses to reject repeated `webhook-id`s, but under that convention a retry of the same message reuses its id, and `deliver` is retried once when slow. The front door stores each `webhook-id` with a hash of its body: a repeat with a different body is rejected as a replay; a repeat with the same body performs nothing again and returns the stored (or in-flight) result. This keeps replay protection without turning a legitimate retry into a missed delivery.

## Consequences

Only a call that completed has a stored result. If the harness dies while a call is in progress, or the call fails before producing an answer, a repeat of that `webhook-id` performs the call again rather than being refused or left unanswered. This is safe only because the tools behind the front door are idempotent on their own keys (`order_id` for orders, `request_id` for deliveries, deterministic idempotency keys for world calls); the `webhook-id` record is the first line of replay protection, not the guarantee of exactly once.
