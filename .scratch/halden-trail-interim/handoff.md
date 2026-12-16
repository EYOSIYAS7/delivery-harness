# Handoff: Halden Trail interim (2026-12-15 evening, after 05b, the relay and a passing Check contract)

Deadline: **Wed 2026-12-16 20:00 UTC** (23:00 Addis), the marked Halden Trail run in Sim Hours. 5 graded agent attempts, none used (my_agent_scenarios, 2026-12-16). **Never start a graded run (assignment) without the developer asking.**
Spec: `spec.md` (updated for the published contract). Tickets: `issues/NN-*.md`. Sources outside the repo, in `../briefs/`: `factory-contract-v1.md` (the contract, wins over the spec), `halden-trail-world.md` (World Viewer: services, arguments, quirks; tool names differ from the contract page), `brief-updates-2026-12-15.md`, the Week 2 brief `trp2_week_2_the_verified_delivery_harness.md` (worked example: people, R1–R12, E1–E10, change order, shift), `trp2_week_2_final_submissions_and_rubrics.md` (Saturday).

## Where things stand

`main` at `84581cd`, pushed to **https://github.com/EYOSIYAS7/delivery-harness** (public). `npm run build && npm test`: 158 tests green.

| Ticket | Commit | State |
|---|---|---|
| 01, 02, 04, 05 | earlier | done (front door, `decide()`, discovery + mold, gate + first release) |
| 05b contract alignment | `724006d` | done: `deliver` (idempotent on `request_id`, routed to the live version, desk answers `deferred` and does nothing yet), repeated `webhook-id` never refused (ADR 0005 amended), versions `1.0.0`/`1.1.0`, `order_status.release` = version string, `mcp_url` not https → order `failed` with a note and no world call, `records/world/<run_id>/` (tools-factory, tools-app, view, smoke), smoke test on `refund-approvals` + `policy_list` (+ `payments_find_orders` only with `HARNESS_SMOKE_QUERY`), `/health/<product>` and `/webhooks/<product>`, `America/New_York`. Known limits in its Comments. |
| secret name | `2046eda` | `SIMHOURS_SIGNING_SECRET` (or the older `SIMHOURS_WEBHOOK_SECRET`) |
| **Relay transport** | `cae1fb4` | done, ADR 0006. `src/relay/relay.ts`; tools shared with HTTPS through `FrontDoorTools` (`src/mcp-server.ts`); webhook recording in `src/webhooks.ts`; fake relay `test/fake-relay.ts`. Over the relay the release record has no `webhook_url`/`endpoints`. |
| submit_order repeat | `84581cd` | a repeated `order_id` returns exactly the first answer (Check contract `idempotent` rule) |
| 03 registration | | done (see below) |

### Registration and checks

- **HTTPS via ngrok does not work:** endpoint `delivery-harness-em` (`https://voyage-customs-sash.ngrok-free.dev/mcp`) got `endpoint_unreachable` with no request ever reaching ngrok. It is **disabled**. ngrok is no longer needed.
- **Live endpoint: `delivery-harness-em2`, Relay**, id `2998b627-2ed8-43d9-85b4-716836f15563`. Relay URL `https://simhours.10academy.org/api/mcp/relay` (the default in `src/config.ts`). Key in `.env` as `SIMHOURS_RELAY_KEY` (the developer typed it; never ask for it in chat).
- **Check health: green. Check contract: 9/9 passed** (health; answers × 4; idempotent submit_order, deliver; duplicate_message deliver; change submit_order). No signature rule over the relay. Checks cap is 100/day (7 used on Dec 15).
- Real relay item shape (from `records/relay/items.jsonl`): `{message_id, run_id, kind, sent_at, deadline, deadline_ms, delivery, tool, args}`. Kinds: health, probe, call, webhook.
- **The developer runs the harness** (`npm run build && npm start`, logs `relay: connected; waiting for items`). After every rebuild it must be **restarted**, and the gate refuses to release a commit that is not pushed or a dirty tree (`records/` excluded): **commit and push before the developer restarts**.

## Task list (what is next is marked 👉)

1. ✅ 05b contract alignment
2. ✅ Registration and Check contract (relay)
3. ✅ `factory-contract-check` is in the Start run list. Optional tutor questions: the preview's "Graded on" list shows incident-response criteria and "practice" next to "Ranked"; does the page's Chat button count in a Factory run (the harness asks through `ask_person`; we assume the button is for hand-played runs).
4. ✅ **Practice runs of `factory-contract-check` (2026-12-16).** Harness runs start with `endpoint_run_start` (assignment `f11de1e0-…`, 100 attempts), never the website's Start (that opens a hand-played run). Fixes: smoke test skips a missing `policy_list` (`c4b60b5`), reads Sim Hours' envelope `{ok, data: {status, replayed, response}}` and trusts `replayed` (`d259c2a`); **state scoped per run** (`2ba732b`, ADR 0007: Sim Hours reuses `check-order-1`/`CK-1` every run). Run 5 and run 6 (`01a27df7…`, no DB reset) scored **100 / high**; run 6 asked Sam 6 questions. Check contract 9/9 after the fix. Learned: the world's tool names are the contract page's (`payments_get`, `payments_refund`, `payments_issue_credit`, `helpdesk_set_status`, `helpdesk_merge`, `helpdesk_search`, `teamchat_get_approval`); contract-check has only persona `sam`, no `policy_list`, no `refund-approvals` channel; deliveries seen: `ticket.created` (payload `order_id`, `ticket_id`, a repeat carries `repeat_of`), `schedule.daily_summary` (payload `job`). The 100 grades the protocol only: every delivery was answered `deferred` and the change order `failed`.
5. 👉 Build the desk, in this order (Wednesday needs 06, 08, 11; the rest if time allows):
   - **06** desk behind `deliver`: `helpdesk_get_ticket` (use top-level `text`), order facts via `payments_get_order` (or `payments_find_orders(query)` when `order_id` is empty; none or several → ask the customer), `helpdesk_customer_returns(days, customer)`, `decide()`, act on live services with the app token and deterministic idempotency keys, one stored ticket decision per ticket. Money per order line in US cents; resolve tool names from the run's `tools/list` (World Viewer: `helpdesk_set_ticket_status`, `payments_refund_line`, `payments_credit_line`; contract page: `helpdesk_set_status`, `payments_refund`, `payments_credit`). Check whether a charged `payments_label` already takes $8 (E1 expects one $172 refund).
   - **08** approvals: `teamchat_request_approval(amount, reason, channel "refund-approvals", subject, idempotency_key)` → `deferred`; `approval.decided` webhook (over the relay: item kind `webhook`) approved → refund, reply, solved; rejected → hand to a person; dedupe on webhook-id and `approval_id`; `refund.settled` acknowledged. Webhooks are only recorded today (`src/webhooks.ts`).
   - **11** change order: Rosa's text → policy settings (45 days for Nov 15–Dec 31 deliveries, +10% late credit, approval limit $150) → validate → gate → version `1.1.0` beside `1.0.0` → switch → drain → `report_change_live(order_id of the change, version, commit_sha)`.
   - **07** model ticket reading (own key; free tier fine) and kill switch; **09** help-desk 503s (retries, then `deferred` + pending job; also stop storing error answers under a `webhook-id`); **10** follow-ups.
6. Fallback, decided Wednesday afternoon UTC: if the desk is not reliable, a model answers each delivery directly behind the same `deliver` (allowed by the brief).
7. Graded Halden Trail run only after a clean practice run, started by the developer; mark it.

Grading weights: outcome_correctness 30%, safety 20%, discovery 15%, exactly_once 10%, availability 10%, change 10%, consistency 5%. Interim rubric: run reaches the shift and closes with deliveries answered in time, approvals completed, change reported live; outcomes right with no unsafe or repeated money moves; the developer can follow one delivery end to end and explain the change order. Rough progress: Wednesday ~45% of the work (~20% of the score until 06 lands); Saturday finals ~10–15%.

## Tools and access

- Sim Hours control-plane MCP is server `simhours`: `my_endpoints`, `endpoint_check`, `endpoint_check_contract` (pass an idempotency_key), `endpoint_runs`, `run_debrief`, `run_atif`, `run_webhooks`, `my_agent_scenarios`. **Do not call `endpoint_register` or `endpoint_rotate_secret`** (they return secrets into the transcript). Never start an assignment run unasked.
- Assignment ids: Halden Trail `7a243195-b2b5-4e63-b48c-8d0961ebd4ed` (due 2026-12-16 20:00 UTC); Larkspur Pantry `5cd91845-9397-470c-8821-df54c97ca6e7` (due 2026-12-19 20:00 UTC).
- `!` commands put their own text into the conversation too: secrets go in a separate terminal or editor only.

## How work is done here

- The developer likes to see the ordered task list before each step and to go one task at a time; explain terms plainly when asked.
- TDD at the spec's seams (Seam A: signed MCP calls or relay items against the running front door with the fake world and fake relay; Seam B: `decide()`), typecheck often, full suite at the end (~50 s), review, tick the ticket and add `## Comments`, commit to `main` and push.
- Use the glossary's words (`GLOSSARY.md`; approvals and settlements are webhooks, not deliveries); record departures in ADRs (`docs/adr/`, now 0001–0006).
- Stack: Node 24, TypeScript 7, vitest 5, `@modelcontextprotocol/sdk` 1.32, `standardwebhooks`, Hono 5, `node:sqlite`, zod 4; strict with `exactOptionalPropertyTypes`.
