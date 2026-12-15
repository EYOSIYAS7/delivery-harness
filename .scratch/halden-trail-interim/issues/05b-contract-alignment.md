# 05b: Contract alignment (the published Factory contract v1)

**What to build:** Bring the front door, the gate and the release record in line with the published Factory contract v1 (`../briefs/factory-contract-v1.md`) and the Dec 15 updates, so Check contract passes and the first practice run can reach the shift. The desk does not decide tickets yet (that is 06): `deliver` routes to the live version and answers honestly that nothing was done. Transport stays HTTPS through the ngrok static domain (ticket 03); the Relay transport is the fallback, not built here.

**Blocked by:** 05 (Gate and first version live)

**Status:** done

## Front door

- [x] **`deliver` tool.** Input `product_id, request_id, kind, virtual_now, payload`; output `request_id, status (handled | deferred | rejected)`, `served_by_version` when a version served it, `summary` (≤ 2,000 chars). Answers well inside 60 s.
  - Routed to the product's live version (a `POST /deliver` on the desk process); the front door adds `served_by_version`.
  - Until 06, the desk answers `deferred` with a summary saying the ticket was received and not yet acted on, and makes **no world calls**.
  - Unknown product, or no live version: `rejected` with a summary saying why (Check contract may call `deliver` for a product it made up). Never a tool error.
- [x] **`deliver` is idempotent on `request_id`.** The first answer is stored in the harness store; the same `request_id` again returns it unchanged and routes nothing. A repeat arriving while the first attempt runs waits for that attempt and returns its answer.
- [x] **A repeated `webhook-id` is never refused** (Dec 15 update: a retry of `deliver` or `submit_order` re-sends the same `webhook-id` with a new timestamp and signature).
  - Same body: the stored answer, as now.
  - Different body: the call is handled again, and the tool's own key (`order_id`, `request_id`) returns the first result. The front door logs it. No more 409.
  - ADR 0005 amended to say so.
- [x] **`order_status.release` is the version string** (`"1.0.0"`), left out until the order is live. The full release record stays in the harness store and records.
- [x] **Version names:** the first version of a product is `1.0.0`; each later one bumps the minor (`1.1.0`, `1.2.0`, …).
- [x] **`submit_order.world`** schema names `webhook_secret`, `inbound_url`, `inbound_secret` (all optional strings; still loose).

## World calls

- [x] **Guard on `world.mcp_url`.** An order whose `mcp_url` does not start with `https://` (Check contract's synthetic world) never connects to the world. It ends `failed` with a plain note saying it is a contract-check order with no reachable world. No retries, no stack traces in the log. (Assumption: Check contract only needs `submit_order` and `order_status` to answer; confirm on the first Check contract.)
- [x] **Saved `tools/list`.** Each run's tool list for the factory token is written to `records/world/<run_id>/tools-factory.json` (names and schemas, never a token or URL). After the release, the app token's list is written beside it as `tools-app.json` if the world gives it; if not, the reason is noted in the ledger, and the order still goes live.
- [x] **Saved answers.** The `view` answer and the smoke test's world answers are written to `records/world/<run_id>/`, so the fake world can be rebuilt from real shapes after the first run.

## Gate and release

- [x] **Smoke test channel** is `refund-approvals` (no `#`).
- [x] **Smoke test read.** `policy_list` (no arguments) is always read. `payments_find_orders` is called only with a real `query`, from the `HARNESS_SMOKE_QUERY` setting (a practice customer id or email, learned from the first run); with no setting, that read is skipped and the note says so.
- [x] **Public base URL setting** `HARNESS_PUBLIC_URL` (the ngrok static domain, `https://…`). The `build` stage refuses to release without it, or when it is not `https://`, as it does for `HARNESS_REPO_URL`.
- [x] **Routes on the front door:**
  - `GET /health/<product_id>`: the live version's health, `200` when healthy, else `503`. Unsigned (Sim Hours may call it as a plain health check).
  - `POST /webhooks/<product_id>`: verifies Standard Webhooks with the `webhook_secret` from that product's order, refuses a bad or missing signature with `401`, answers a valid one `200` within 10 s, and appends the event to `records/webhooks/<product_id>.jsonl` (type, webhook-id, event id, time; no secrets). Acting on events is ticket 08. An unknown product gets `404`.
- [x] **`mark_build_complete`** sends `{order_id, release: {product_id, version, repo_url, commit_sha, webhook_url, endpoints: {health}, notes}}`, with `webhook_url` = `<public>/webhooks/<product_id>` and `endpoints.health` = `<public>/health/<product_id>`. The flat-fields fallback is removed: the contract fixes the shape.

## Desk

- [x] **`POLICY_V1.timeZone` is `America/New_York`** (the shop runs on US Eastern). Decision tests still pass E1–E10 and post-change E1, E3.

## Docs

- [x] `spec.md`: `deliver`'s shape and idempotency, approvals and refund settlements as webhooks (not deliveries), empty `order_id` on `ticket.created`, the 60-question cap, `America/New_York`, version names, public routes.
- [x] `GLOSSARY.md`: approvals arrive as signed webhooks at the app's webhook URL.
- [x] `.env.example`: `HARNESS_PUBLIC_URL`, `HARNESS_SMOKE_QUERY`; the comment about the tunnel says ngrok.

## Tests (Seam A unless noted)

- [x] `deliver`: answers for a live product with `served_by_version: "1.0.0"`; `rejected` for an unknown product and for a product with no live version; same `request_id` twice (in sequence and concurrently) gives one routed call and identical answers.
- [x] Repeated `webhook-id` with a different body is answered, not refused, and does not act twice (`submit_order` and `deliver`).
- [x] `order_status.release` is `"1.0.0"` once live and absent before.
- [x] A non-https `mcp_url` order ends `failed` with the contract-check note and no world connect.
- [x] `tools-factory.json` and the `view` answer are written for the run, with no token in them.
- [x] Smoke test posts to `refund-approvals`, reads `policy_list`, and calls `payments_find_orders` with the query only when set.
- [x] Release record carries `webhook_url` and `endpoints.health` under the public base URL; `build` refuses without `HARNESS_PUBLIC_URL`.
- [x] `/health/<product>` 200 when live and healthy, 503 otherwise; `/webhooks/<product>` 200 signed with the order's `webhook_secret`, 401 with another secret, 404 for an unknown product.
- [x] Seam B: the timezone change keeps every decision example passing.
- [x] The fake world follows the contract: `teamchat_post` refuses `#…` with `channel_unknown`; `payments_find_orders` requires `query`; `mark_build_complete` requires the `release` object.

## Comments

**2026-12-15, implemented.** Full suite green: `npm run build && npm test`, 149 tests (was 133).

Where it lives:
- `deliver`: `src/deliveries/deliveries.ts` (store keyed on `request_id` in the harness store, in-flight waiting, routing to the live version's `POST /deliver`), registered in `src/mcp-server.ts`. Desk side: `receiveOnly()` in `src/reference-desk/main.ts`.
- Repeated `webhook-id`: `src/webhook-id-guard.ts` (`repeat-new-body`), logged in `src/front-door.ts`; ADR 0005 amended.
- Versions `1.0.0`, `1.1.0`, …: `versionName()` in `src/versions/version-store.ts`. `order_status` gives `release` as the version and leaves out `stage` / `release` when there is none (`src/orders/order-pipeline.ts`).
- `mcp_url` guard and `tools-factory.json`: `src/orders/order-pipeline.ts` (`NO_WORLD_NOTE`). `view` saved by `src/discovery/discover-stage.ts`; smoke answers and `tools-app.json` by `src/gate/gate-stages.ts`; files under `records/world/<run_id>/` via `Records.writeWorld`.
- Public routes `/health/:productId` and `/webhooks/:productId`: `src/front-door.ts`; webhook secret from `OrderStore.webhookSecretOf`; events appended to `records/webhooks/<product>.jsonl`.
- Settings: `HARNESS_PUBLIC_URL`, `HARNESS_SMOKE_QUERY` in `src/config.ts` and `.env.example`.
- Tests: `test/deliver.test.ts`, `test/public-routes.test.ts`, new cases in `test/gate.test.ts`, `test/orders.test.ts`, `test/front-door.test.ts`, `test/reference-desk/decide.test.ts`.

Checked by hand: the ngrok tunnel (`voyage-customs-sash.ngrok-free.dev`) carries a signed `describe` (200) and refuses bad or missing signatures (401); a browser-like client gets ngrok's warning page, a program does not.

Known limits, for later tickets:
- **A failed delivery's error is stored under its `webhook-id`.** If the desk does not answer, `deliver` answers a tool error, and the front door stores that response for the `webhook-id`; a same-body retry then gets the error again instead of routing once more. The `request_id` itself stores nothing, so a retry under a new `webhook-id` does route. Ticket 09 (pending jobs, `deferred`) should also stop storing error answers.
- **`order_status` for an unknown `order_id` is a tool error.** If Check contract asks about an order it never sent, that may count against "answers for all 4 tools"; see the first Check contract result.
- **Assumption to confirm on Check contract:** a synthetic-world order ending `failed` is acceptable.
- The retry-with-new-body test covers `describe` and `deliver`; `submit_order` relies on its `order_id` idempotency, tested separately.
- `payments_find_orders`' answer shape is unknown; `firstOrderId()` takes an `order_id` field or the first string of a list.
