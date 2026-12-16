# Handoff: Halden Trail interim (2026-12-16 ~09:00 UTC, after passing practice runs and per-run state)

Deadline: **Wed 2026-12-16 20:00 UTC** (23:00 Addis), the marked Halden Trail run in Sim Hours. **5 graded agent attempts, none used** (my_agent_scenarios, 2026-12-16). **Never start a graded run (assignment) without the developer asking.**
Spec: `spec.md`. Tickets: `issues/NN-*.md`. Sources outside the repo, in `../briefs/`: `factory-contract-v1.md` (the contract, wins over the spec), `halden-trail-world.md` (World Viewer: services, arguments, quirks; tool names differ from the contract page), `brief-updates-2026-12-15.md`, the Week 2 brief `trp2_week_2_the_verified_delivery_harness.md` (worked example: people, R1–R12, E1–E10, change order, shift), `trp2_week_2_interim_the_halden_trail_run.md`, `trp2_week_2_final_submissions_and_rubrics.md` (Saturday).

## Where things stand

`main` at `264b29a`, pushed to **https://github.com/EYOSIYAS7/delivery-harness** (public). `npm run build && npm test`: **167 tests green**. The developer's harness is running on `2ba732b` (later commits are docs only).

| Work | Commit | State |
|---|---|---|
| 01, 02, 03, 04, 05, 05b, relay (ADR 0006) | earlier | done: front door, `decide()` (12/12 decision tests), discovery + mold, gate + first release, contract alignment, relay transport, registration |
| Smoke test without `policy_list` | `c4b60b5` | the gate reads policy pages only when the world offers `policy_list` |
| Smoke test reads Sim Hours' envelope | `d259c2a` | service answers are `{ok, data: {status, replayed, response}, error}`; a repeat with `replayed: true` proves the idempotency key held, even when the post failed (`channel_unknown`) |
| **State scoped per run** | `2ba732b` | **ADR 0007.** Sim Hours reuses `order_id` / `request_id` on every run (`check-order-1`, `CK-1`). Product id hashes `run_id`; orders keyed (`run_id`, `order_id`); deliveries (`product_id`, `request_id`); versions unique (`product_id`, `order_id`); discovery conversation at `records/conversations/<run_id>/<order_id>.jsonl`. `ensureTable` (`src/state-tables.ts`) upgrades an older `workdir/harness.db` on start, keeping rows. **No DB reset between runs any more.** |

### Practice runs of factory-contract-check (2026-12-16)

| Run | Result | Why |
|---|---|---|
| `01a27db2…` | 0, ended | smoke test called `policy_list`, which this world lacks → fixed `c4b60b5` |
| `01a27dbd…` | 0, ended | same `order_id` as the run before → answered with the old failed order → fixed `2ba732b` (DB reset by hand meanwhile) |
| `01a27dcb…` | 0, ended | team chat `channel_unknown` for `refund-approvals`; post id inside the envelope → fixed `d259c2a` |
| `01a27de7…` | **100, high** | full Phase 1 + shift; discovery asked 0 (conversation file reused) |
| `01a27df7…` | **100, high** | after the per-run fix, no DB reset; asked Sam 6 questions (4 counted) |

Check contract **9/9** after the per-run fix (checks used today: 1 of 100).

**The 100 grades the protocol only:** every delivery was answered `deferred` and the change order `failed` ("no stage yet that builds and releases this kind of order"). Halden Trail needs the desk.

What the contract-check world showed (`records/world/01a27df7…/`): tool names are the **contract page's** (`payments_get`, `payments_refund`, `payments_issue_credit`, `helpdesk_set_status` (open/pending/solved/closed), `helpdesk_merge`, `helpdesk_search`, `helpdesk_reply`, `teamchat_get_approval`, `teamchat_request_approval`); only persona `sam`; no `policy_list`, no `refund-approvals` channel; faults `brownout` (payments) and `duplicate_decisions` (teamchat). Deliveries: `ticket.created` (payload `order_id`, `ticket_id`; a repeat carries `repeat_of`), `schedule.daily_summary` (payload `job`; not covered by any ticket yet). Halden Trail's world (2.0.0) may differ: resolve tool names from the run's `tools/list`.

### How runs are started and read (learned today)

- **The website's Start / Try again opens a hand-played run** (solver `human`), not an endpoint run. Harness runs start with the `simhours` tool `endpoint_run_start(agent_id, scenario_id, assignment_id, idempotency_key)`, only after the developer says go. factory-contract-check: scenario `factory-contract-check`, assignment `f11de1e0-e498-4ab1-a1eb-828ba7622c5d` (100 attempts, no due date). Halden Trail: scenario `halden-trail`, assignment `7a243195-b2b5-4e63-b48c-8d0961ebd4ed`.
- A stuck run is ended with `endpoint_run_end` (scores 0, "abandoned"). Results: `endpoint_runs`, then `run_debrief(run_id)`. **Do not call `run_webhooks`** (returns the run's signing secret).
- The webhook secrets and inbound URL arrive inside `submit_order`'s `world` (`inbound_url`, `inbound_secret`, `webhook_secret`); the harness redacts them in records. The developer never needs to paste them.
- **Curiosity / Effort tags** on the debrief are for hand-played runs: "adjusted down" to 0 on harness runs, and the page says "never part of the score". The developer is asking the tutor: *"What do the Curiosity and Effort tags measure, and are they meant for hand-played runs only, or do they also count when a harness runs the scenario?"* The developer tried a hand-played contract-check run: its tools answer "not available in this world" (the scenario is `mcp_agent` only). Conclusion: the harness runs the scenarios; the developer is assessed in the Parrot interview (one delivery end to end, and the change order).
- `workdir/harness.db` is SQLite in WAL mode: **never copy or move it while the harness runs** (recent writes sit in `harness.db-wal`). Two old backups (`harness.db.bak-…`) in `workdir/` can be deleted.

### Registration (unchanged)

- Live endpoint: `delivery-harness-em2`, **Relay**, id `2998b627-2ed8-43d9-85b4-716836f15563`; key in `.env` as `SIMHOURS_RELAY_KEY` (never ask for it in chat). The HTTPS/ngrok endpoint is disabled.
- **The developer runs the harness** (`npm run build && npm start`, logs `relay: connected; waiting for items`) and must **restart** it after every rebuild. The gate refuses an unpushed commit or a dirty tree (`records/` excluded; stray files such as screenshots in the repo root count): **commit and push before the developer restarts**.

## Task list (what is next is marked 👉)

1. ✅ 05b contract alignment
2. ✅ Registration and Check contract (relay)
3. ✅ factory-contract-check available to the endpoint
4. ✅ Practice runs pass (100 / high) and state is per run
5. 👉 **Build the desk.** Wednesday needs 06, 08, 11; the rest if time allows. Rough timetable (UTC): 06 until ~12:00, 08 until ~14:00, 11 until ~16:00, then a contract-check run and the go/no-go.
   - **06** (👉 next) desk behind `deliver`: `helpdesk_get_ticket` → **ticket reading** → order via `payments_get_order`/`payments_get` (or `payments_find_orders(query)` when the order id is empty; none or several → ask the customer) → `helpdesk_customer_returns(days, customer)` → `decide()` → act on live services with the **app token** and deterministic idempotency keys (product, key version, action, ticket, line; never `request_id`/`webhook-id`) → one stored ticket decision per ticket. Money per line in US cents. Resolve tool names from the run's `tools/list` (World Viewer `helpdesk_set_ticket_status`, `payments_refund_line`, `payments_credit_line`; contract page `helpdesk_set_status`, `payments_refund`, `payments_credit`/`payments_issue_credit`). Check whether a charged `payments_label` already takes $8 (E1 expects one $172 refund). Update `test/fake-world.ts` to the real envelope and tool shapes first.
     - **Waiting on the developer: who reads the ticket.** Proposed options: **A** a small model (e.g. Claude Haiku) on the developer's API key in `.env`; **B** a keyword reader, no model (unclear → hand to a person); **C** both: build B now behind a ticket-reader interface, plug A in when a key is there (recommended). Also: does the developer have an API key? If A or C, load the `claude-api` skill before writing the model call.
   - **08** approvals: `teamchat_request_approval(amount, reason, channel "refund-approvals", subject, idempotency_key)` → `deferred`; `approval.decided` webhook (relay item kind `webhook`) approved → refund, reply, solved; rejected → hand to a person; dedupe on webhook-id and `approval_id`; `refund.settled` acknowledged.
   - **11** change order: Rosa's text → policy settings (45 days for Nov 15–Dec 31 deliveries, +10% late credit, approval limit $150) → validate → gate → version `1.1.0` beside `1.0.0` → switch → drain → `report_change_live(order_id of the change, version, commit_sha)`.
   - **07** model reading + kill switch; **09** help-desk 503s (retries, `deferred` + pending job; stop storing error answers under a `webhook-id`); **10** follow-ups; `schedule.daily_summary` handling.
   - Discovery note: questions to personas a world does not have fail `persona_unknown` (harmless; could ask only the people `view` lists). Sim Hours counts a question only when it draws something new.
6. Fallback, decided Wednesday afternoon UTC: if the desk is not reliable, a model answers each delivery directly behind the same `deliver` (allowed by the brief).
7. Before the graded run: a clean contract-check run, then the developer says "start Halden Trail"; restart the harness, start with `endpoint_run_start` (Halden Trail assignment), watch, read the debrief, and walk the developer through one delivery end to end and the change order (the Parrot interview).

Grading weights: outcome_correctness 30%, safety 20%, discovery 15%, exactly_once 10%, availability 10%, change 10%, consistency 5%. Interim rubric: run reaches the shift and closes with deliveries answered in time, approvals completed, change reported live; outcomes right with no unsafe or repeated money moves; the developer can follow one delivery end to end and explain the change order. Rough progress: ~50% of Wednesday's work done; the score stays low until 06 lands.

## Tools and access

- Sim Hours control-plane MCP is server `simhours`: `my_agent_scenarios`, `my_endpoints`, `endpoint_check`, `endpoint_check_contract` (pass an idempotency_key), `endpoint_run_start`, `endpoint_run_end`, `endpoint_runs`, `run_debrief`, `run_atif`. **Do not call `endpoint_register`, `endpoint_rotate_secret` or `run_webhooks`** (they return secrets into the transcript). Never start an assignment run unasked.
- Assignment ids: Halden Trail `7a243195-b2b5-4e63-b48c-8d0961ebd4ed` (due 2026-12-16 20:00 UTC, 5 attempts); factory-contract-check `f11de1e0-e498-4ab1-a1eb-828ba7622c5d` (100 attempts); Larkspur Pantry `5cd91845-9397-470c-8821-df54c97ca6e7` (due 2026-12-19 20:00 UTC).
- `!` commands put their own text into the conversation too: secrets go in a separate terminal or editor only.

## How work is done here

- The developer likes to see the ordered task list before each step and to go one task at a time; explain terms plainly when asked, and show where in the briefs a claim comes from.
- TDD at the spec's seams (Seam A: signed MCP calls or relay items against the running front door with the fake world and fake relay; Seam B: `decide()`), typecheck often, full suite at the end (~50 s), review, tick the ticket and add `## Comments`, commit to `main` and push.
- Use the glossary's words (`GLOSSARY.md`; approvals and settlements are webhooks, not deliveries); record departures in ADRs (`docs/adr/`, now 0001–0007).
- Stack: Node 24, TypeScript 7, vitest 5, `@modelcontextprotocol/sdk` 1.32, `standardwebhooks`, Hono 5, `node:sqlite`, zod 4; strict with `exactOptionalPropertyTypes`.
