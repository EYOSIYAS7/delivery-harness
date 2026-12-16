# Harness state is scoped per run

On 2026-12-16 the second practice run of factory-contract-check sent the same `order_id` as the first (`check-order-1`; Sim Hours reuses a scenario's ids on every run). The harness kept orders by `order_id` alone, so it took the new run's `submit_order` as a repeat, answered with the earlier run's failed order and did no work. Deliveries (`request_id`, such as `CK-1`), versions (unique `order_id`) and discovery's conversation file (`conversations/<order_id>.jsonl`, which made a later run skip every question already answered) had the same flaw. A second Halden Trail attempt would have hit all of them.

Each run is now its own order and its own product:

- The product id hashes `run_id` with `order_id`, so a new run gets a new product: its own versions (starting at `1.0.0`), live pointer, product store, ledger file and mold. Sim Hours sends the product id back on `deliver` and on change orders, so those stay in the run.
- Orders are keyed by (`run_id`, `order_id`); a repeat within a run still gets exactly the first answer. `order_status` names only `order_id`, so it answers for the newest run's order: runs on one endpoint do not overlap in practice.
- Deliveries are keyed by (`product_id`, `request_id`); versions are unique per (`product_id`, `order_id`).
- Discovery's conversation is `conversations/<run_id>/<order_id>.jsonl`, so every run asks its questions afresh, and a restart within a run still skips answered ones.

A database written by an older harness upgrades itself when the harness starts (`ensureTable`): a table whose stored definition differs is rebuilt with the new keys and its rows copied across, so no manual reset is needed.

## Consequences

`order_status` for an `order_id` from an older run after a newer one has started answers the newer run's order. Webhook ids (`webhook_ids`) and relay message ids stay global: both are unique per message in Sim Hours.
