# A repeated webhook-id with the same body is answered from storage, not rejected

Sim Hours signs calls with Standard Webhooks and asks harnesses to reject repeated `webhook-id`s, but under that convention a retry of the same message reuses its id, and `deliver` is retried once when slow. The front door stores each `webhook-id` with a hash of its body: a repeat with a different body is rejected as a replay; a repeat with the same body performs nothing again and returns the stored (or in-flight) result. This keeps replay protection without turning a legitimate retry into a missed delivery.
