# 06: The app runtime, extracted from the reference desk

**What to build:** A small runtime that every built product runs on, extracted from the reference desk (`src/reference-desk/handle-ticket.ts`, `main.ts`, `product-store.ts`), so exactly once does not depend on what the coding agent writes: `/deliver`, `/event`, `/health`; stored result per `request_id`; claim lease and one stored decision per ticket; idempotency keys from facts; temporary failures retried with backoff **and jitter**, permanent ones never; above-limit money deferred to an approval and moved once on `approval.decided`; `refund.settled` handled once per refund id; `schedule.*` routed to a product handler; the desk-services client (world calls through the harness, no token in the app); amounts as integer minor units; time-zone helpers. The product supplies `read`, `decide`, `act`, `reply` and schedule handlers through a typed interface. See spec stories 20, 23–30.

**Blocked by:** none (tests use 03 once it lands)

**Status:** done (2026-12-18). `runtime/` (no packages; Node runs it with type stripping), `runtime/README.md` for the builder, desk services `POST /model` on the router's reader stage with tokens and cost per call (counted per delivery as `model_usage`). The reference desk was **not** rewired: it stays interim scaffolding, and the runtime is proven by an example product (`test/fixtures/example-product`) against the same cases instead (16 tests, including a product served as its own process).

- [x] Lives in the harness at `runtime/`, copied into a product repository by a commit labelled `harness: app runtime <harness commit>`.
- [ ] ~~The reference desk is rewired onto the runtime~~ (dropped for time: proven by the example product instead).
- [x] A minimal example product on the runtime passes the existing exactly-once, approval and outage tests.
- [x] Runs as plain Node with types stripped (no parameter properties).
