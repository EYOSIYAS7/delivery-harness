# Handoff: Halden Trail interim (2026-12-15, after ticket 05 and the published contract)

Deadline: **Wed 2026-12-16 20:00 UTC** (23:00 Addis), the marked Halden Trail run in Sim Hours. 3 graded attempts, none used.
Spec: `spec.md` in this folder (written **before** the contract was published; where it disagrees with the sources below, the sources win). Tickets: `issues/NN-*.md`.

## Read these first: the published sources (outside this repo, in `../briefs/`)

| File | What it is |
|---|---|
| `../briefs/factory-contract-v1.md` | **The Factory contract v1 & schema guide** (Sim Hours, Practice → Help). Exact front-door tools, world tools, `mark_build_complete` JSON, delivery payloads, webhook envelopes, relay, Check contract rules, grading weights. |
| `../briefs/halden-trail-world.md` | The Halden Trail World Viewer: each service's operations with arguments and quirks. **Its tool names differ from the contract page in places** (table at its end). |
| `../briefs/brief-updates-2026-12-15.md` | Only the sections of the Week 2 brief that changed since the Dec 14 copy (`trp2_week_2_the_verified_delivery_harness.md`), verbatim. |
| `../briefs/simhours.md` | Older notes; its "still to come" list is now answered by the contract page. |

## Done (on `main`, all green: `npm run build && npm test`, 133 tests)

| Ticket | Commit | What exists |
|---|---|---|
| 01 Signed front door answers `describe` | `4afe33d` | `src/front-door.ts` (Hono + MCP SDK stateless Streamable HTTP at `/mcp`), Standard Webhooks verification on raw bytes (`src/signature.ts`, ±300 s), `webhook-id` rule (ADR 0005), `describe`. |
| 02 Ticket decision under policy v1 | `8956e62` | `src/reference-desk/`: pure `decide()`, policy as data, `governingPolicy()`, integer cents, replies. Seam B tests. |
| 04 New-product order through discovery | `bb8e8ce` | World client `src/world/world-client.ts` (fake: `test/fake-world.ts`), orders pipeline `src/orders/` (one ledger line per stage), discovery `src/discovery/` (23 questions, mold), records `src/records.ts`. |
| 05 Gate and first version live | `c123549` | Gate stages `src/gate/gate-stages.ts`: `build` (refuses unknown commit, empty `HARNESS_REPO_URL`, dirty/moved/unpushed tree), `test-decisions` (desk's `main.js check`: E1–E10 + post-change E1, E3), `test-practice-reset`, `test-practice-smoke`, `deploy-health`, `deploy-release` (live pointer, then `mark_build_complete`). Desk program `src/reference-desk/main.ts` (`check` / `serve`, `/health`, exits when stdin closes), product store per product, versions + live pointer `src/versions/`. `FrontDoor.liveVersion(productId)`. Details in ticket 05's Comments. |
| hosting docs | `84784da` | ngrok free static domain instead of a named Cloudflare tunnel (no domain of our own). Steps in ticket 03's Comments. |

## What the published contract changes (the new plan's reason)

The contract and world answer most of our guesses, and several things in the code are now known wrong:

**Front door (Check contract fails today):**
1. **No `deliver` tool yet.** Input `product_id, request_id, kind, virtual_now, payload`; output `request_id, status (handled|deferred|rejected)`, optional `served_by_version`, `summary` (≤ 2,000 chars). Idempotent on `request_id`; retried once with the same id. Halden deadline 120 s.
2. **`order_status.release` must be the version string** (`"1.0.0"`), not the release object. Rename versions `v1`/`v2` → `1.0.0` (first), `1.1.0` (change).
3. **Check contract sends a synthetic `world.mcp_url`:** skip background world calls unless `mcp_url` starts with `https://` (else orders fail noisily). Check contract rules: health, answers for all 4 tools, deadline, output_schema, idempotent (submit_order, deliver), duplicate_message, change, signature.
4. `submit_order.world` now also carries `webhook_secret`, `inbound_url`, `inbound_secret` (our loose schema keeps them; nothing uses them yet).

**Release and webhooks:**

5. `mark_build_complete` = `{order_id, release: {product_id (set it explicitly), version, repo_url, commit_sha (7–64 hex), image_digest?, webhook_url, endpoints: {health}, notes}}` → `{order_id, product_id, version, seq, repeat}`, **idempotent per run** (so a repeat after a crash is harmless). `webhook_url` and `endpoints.health` must be **public https** addresses: serve them from the front door's ngrok domain (e.g. `/webhooks/<product>`, `/health/<product>`) and pass them to the live version. Needs a new setting for the public base URL.
6. **Approval decisions and refund settlements arrive as webhooks to the app's `webhook_url`**, not `deliver`: envelope `{type, timestamp, data}`, Standard Webhooks signed with `world.webhook_secret`, answer 2xx within 10 s, retried at +5 s/+30 s/+2 min, can arrive twice or out of order: dedupe on `webhook-id` **and** the event's own id. `approval.decided` data `{approval_id, subject, amount, decision approved|rejected, by}`; `refund.settled` data `{refund_id, order_id, amount, status}`.
7. `report_change_live` = `{order_id (of the change), version, commit_sha?, endpoints?}`; answers `build_not_complete` before the build is marked complete.

**Gate smoke test (would fail against the real world):**

8. Team chat channel is `refund-approvals` **without `#`** (`#…` → `channel_unknown`).
9. `payments_find_orders` needs a `query` (customer id or email). We pass `{}`.

**Desk logic (tickets 06–11):**

10. `deliver` `ticket.created` payload is `{ticket_id, order_id}`; read the message with `helpdesk_get_ticket` → `{ticket_id, ticket, text, replies, merged_into}`, **use top-level `text`**.
11. **Tool names differ between sources** (viewer: `helpdesk_set_ticket_status`, `payments_refund_line`, `payments_credit_line`, `payments_find_orders(query)`; contract page: `helpdesk_set_status`, `payments_refund`, `payments_credit`). Resolve names from the run's `tools/list`, never hard-code one set.
12. Money is **per order line** in **US cents**; `payments_refund_line(amount, reason, line_id, order_id, idempotency_key)` refuses more than the line's remaining (`exceeds_remaining`); `payments_credit_line(amount, reason, line_id, customer, order_id, …)`; `payments_replacement` → `out_of_stock`; `payments_exchange(sku, …)`; `payments_label(free, line_id, order_id, …)` **"free or charged"**: check whether a charged label itself takes $8 before also deducting $8 from the refund (E1 expects one $172 refund). `payments_get_order` lines carry paid, list_price, final_sale, kit parts, refunded, credited, remaining; order has gift, dispute_open, shipping line. `helpdesk_customer_returns(days, customer)` by customer id.
13. **Time zone: the shop runs on US Eastern.** `POLICY_V1.timeZone` is `America/Denver`: change to `America/New_York` (day counts can shift by one near midnight).
14. Approver decides ~20 virtual min after `teamchat_request_approval(amount, reason, channel, subject, idempotency_key)`; refunds settle ~30 virtual min later. Every write is idempotent on `idempotency_key` (a repeat answers the first result).
15. `view` returns the brief, people (id, display_name, role, **suggested_questions**), virtual clock and phase. `policy_list` / `policy_read` hold the returns policy text (R1–R12).
16. No model is given in this run (no `model_gateway`): use our own key; free tiers suffice; cost is not scored. A model answering each delivery directly is an allowed fallback for Wednesday.
17. Grading weights: outcome_correctness 30%, safety 20%, discovery 15%, exactly_once 10%, availability 10%, change 10%, consistency 5%.

## The plan (changed because of the above)

1. **Contract pass: new ticket before 06** (agent). Write it as `issues/05b-contract-alignment.md`, then implement with `/mattpocock-skills:implement`:
   - `deliver` tool, idempotent on `request_id` (stored first answer, in-progress repeat waits for the first attempt), routed to the live version; for now the desk may answer every ticket by handing it to a person, so Check contract passes before 06 lands.
   - `order_status.release` as the version string; versions `1.0.0`, `1.1.0`.
   - Guard world calls on `mcp_url` starting with `https://`.
   - Public base URL setting; `/webhooks/<product>` and `/health/<product>` on the front door, forwarded to the live version; `webhook_url` and `endpoints.health` in the release record.
   - Smoke test: `refund-approvals` without `#`; a real `payments_find_orders` query (learn a customer from the practice data, e.g. via `helpdesk`/`view`, or from the first run's `tools/list` and data).
   - Save each run's `tools/list` for both tokens (names and schemas, never tokens) under `records/`, so the first contract-check run gives exact schemas; then rebuild `test/fake-world.ts` from them.
   - `America/New_York` in `POLICY_V1`.
2. **Developer: register** (ticket 03): push `main` to a private GitHub repo, `HARNESS_REPO_URL` in `.env`; ngrok static domain → `localhost:8787`; register **in the Sim Hours page** (My agents → Endpoints, contract factory 1.0.0, HTTPS, `https://<domain>/mcp`); signing secret in `.env` as `SIMHOURS_WEBHOOK_SECRET`; Check health. Then Claude runs Check contract through the MCP until it passes.
3. **Contract-check scenario.** It is **not listed as a practice scenario** for this account (`my_agent_scenarios` shows only the two assignments). Developer: check the Start run list in the Sim Hours page; if absent, ask the tutor, or the first end-to-end test costs a graded attempt.
4. **Then build, in order of what is graded:**
   - **06** desk behind `deliver`: read ticket by id, order facts, returns history, `decide()`, act on live services (app token) with deterministic idempotency keys, ticket claims and one stored ticket decision per ticket in the product store, delivery records (`deliveries/` with request id, served-by version, status, time).
   - **07** model ticket reading on our own key (facts only, ADR 0004) and the kill switch.
   - **08** approvals through the signed webhook (request approval → `deferred`; `approval.decided` approved → refund, reply, solved; rejected → hand to a person; duplicates pay once; `refund.settled` acknowledged).
   - **11** change order: model → policy settings → validate → gate → new version beside old → switch → drain → `report_change_live`.
   - **09** help-desk 503 outage, simplified: retries then `deferred` with a pending job.
   - **10** follow-ups completing offers: last.
5. **Graded run** only once contract-check (or a full practice path) is clean. Mark the run.
6. **Fallback** if the desk is not reliable by Wednesday afternoon UTC: a model answers each delivery behind the same `deliver`, exactly-once and change-order code (allowed by the brief).

Update `spec.md`, `GLOSSARY.md` (approvals are webhooks, not deliveries) and tickets 06/08/09/10 as each is picked up, from the sources above.

## Tools and access

- **Sim Hours control-plane MCP** is connected as server `simhours` (local scope; the developer's personal token, not in the repo). Useful: `my_agent_scenarios`, `my_endpoints`, `endpoint_check`, `endpoint_check_contract` (20 checks/day shared), `endpoint_runs`, `run_debrief`, `run_atif`, `run_webhooks`. It has **no scenario content tools**. **Do not call `endpoint_register` or `endpoint_rotate_secret`** (they return the signing secret into the transcript); **never start a graded run** (`assignment_id`) without the developer asking.
- Assignment ids: Halden Trail `7a243195-b2b5-4e63-b48c-8d0961ebd4ed` (scenario `halden-trail` 2.0.1, due 2026-12-16 20:00 UTC); Larkspur Pantry `5cd91845-9397-470c-8821-df54c97ca6e7` (Friday, due 2026-12-19 20:00 UTC).

## How work is done here

- `/mattpocock-skills:implement <ticket path>`: TDD in vertical slices at the spec's seams (Seam A: signed MCP calls against the running front door with the fake world; Seam B: `decide()`), typecheck often, full suite at the end, two-axis `code-review`, fix real findings test-first, tick the ticket and add `## Comments`, commit to `main`.
- Use the glossary's words (a gate stage is not a "step"; the test latch is not a "gate"); flag ADR departures in the ADR.
- Stack: Node 24, TypeScript 7, vitest 5, `@modelcontextprotocol/sdk` 1.32, `standardwebhooks`, Hono 5, `node:sqlite`, zod 4; strict with `exactOptionalPropertyTypes`; MCP tool answers as type aliases.
- Tests that start the desk spawn `node` on TS sources (`test/ts-resolve-hook.mjs`); the full suite takes about 1.5 minutes.
