# Handoff: Halden Trail interim (2026-12-16 ~14:05 UTC, desk built, ready for the graded run)

Deadline: **Wed 2026-12-16 20:00 UTC** (23:00 Addis), the graded Halden Trail run in Sim Hours. **5 graded attempts, none used.** **Never start a graded run (assignment) without the developer saying so.**

**👉 Next step:** the developer opens a new session. Ask whether to **start the graded Halden Trail run** (my recommendation: go). The harness is already running the latest code (restarted on `a42c897`; HEAD `7c295a6` only adds records). If the developer says go:
`endpoint_run_start(agent_id 2998b627-2ed8-43d9-85b4-716836f15563, scenario_id "halden-trail", assignment_id 7a243195-b2b5-4e63-b48c-8d0961ebd4ed, idempotency_key "halden-trail-graded-1")`.
Then watch `records/ledger/<product>.jsonl` and `records/deliveries/<product>.jsonl` (newest files) every few minutes. The run takes about 30–60 minutes. Read `endpoint_runs` and `run_debrief(run_id)` when it closes. Then walk the developer through one delivery end to end and through the change order, to prepare for the Parrot interview.

Spec: `spec.md`. Tickets: `issues/NN-*.md`. Briefs outside the repo, in `../briefs/`: `factory-contract-v1.md` (the contract), `halden-trail-world.md` (World Viewer tool list and fields), `trp2_week_2_the_verified_delivery_harness.md` (R1–R12, E1–E10, Rosa's change order), the interim brief, and the final rubrics.

## Where things stand

`main` at `7c295a6`, pushed to https://github.com/EYOSIYAS7/delivery-harness. **215 tests green**, build clean.

| Commit | What |
|---|---|
| `d680c7c`, `6cd0ac7`, `32e95b1` | **Ticket 06**: the desk behind `deliver`. Desk services (ADR 0008): the desk child gets no world tokens and no NVIDIA key; it calls the harness's localhost `/world/tools`, `/world/call` and `/read`, which use the app token. Ticket reader: **Nemotron Super** (`nvidia/nemotron-3.5-super-vl-120b-a12b`, `enable_thinking: false`, about 2 s, 12 s timeout), with the keyword reader as backup. The model only reads (ADR 0004); `decide()` decides. Ticket and order are fetched in parallel. An unreadable named order goes to a person. Idempotency keys are `${product}:k1:${action}:${ticket}:${part}`. Each ticket has one stored decision and a claim lease (90 s). |
| `8316b28` | **Ticket 08**: approvals. Above the limit, the desk calls `teamchat_request_approval` (channel `refund-approvals`, then `#refund-approvals`) and answers `deferred`. `approval.decided` (relay webhook → `Deliveries.forwardEvent` → desk `/event`) is settled once: approved → carry out; rejected → note + person. Duplicates return the stored result. |
| `a706cb4` | **Ticket 11**: change order (ADR 0009). The pattern reader goes first (Nemotron only if it finds nothing). Rosa's text gives windows Nov 15–Dec 31 = 45 days, others 30, +10% late credit, approval limit $150. The change is validated and applied on top of the latest policy from the change's `virtual_now`, then written to `records/policies/<product>/1.1.0.json`. Stages: change-policy → build → test-decisions → deploy-health (1.1.0 beside 1.0.0) → deploy-switch (`report_change_live {order_id, version, commit_sha}`; the old version drains 30 s, then stops). Each ticket keeps the policy in force when it was opened. |
| `2d7c6e0` | **Halden Trail shapes** (from the World Viewer, never seen live): lines with `paid`/`remaining`, `dispute_open`, a shipping line; per-line `payments_refund_line` (split across lines, never above remaining; shipping on the shipping line) and `payments_credit_line` (to a customer id); `helpdesk_customer_returns(customer, days: 90)`; `payments_replacement` out_of_stock → decide again with money (R3). Fake world option `halden` + `test/halden-desk.test.ts`. The keyword reader now reads "unworn". |
| `a42c897` | **Retries** (part of 09): a passing failure (503/timeout/unavailable) is retried after 1, 2 and 4 s. A ticket that still fails is answered `deferred` and retried in the background after 30 s, 90 s and 4 min. |
| `7c295a6` | The developer's commit of the run records. |

### Practice runs of factory-contract-check today

All the later ones scored **100 / high**: `01a27eb1`, `01a27ec1`, `01a27f10`, and the final one, **`01a27f1f` (on `a42c897`)**. CK-1 and CK-2 were handled in about 10 s, and the duplicate CK-1 was answered from the stored result. That world's change order is "From now on, post every refund in #approvals too", which isn't a policy setting, so it **fails safely** (the live version is untouched), and that didn't cost points. `schedule.daily_summary` is answered `deferred`.

### Honest risks for the graded run

1. Halden Trail's real ticket and order field names haven't been seen yet. The order reader accepts many variants. If it still can't read an order, the ticket goes to a person (safe, but it costs correctness).
2. Approvals, the version switch and `report_change_live`, and the help-desk outage have only run in our tests, never in a real world.
3. `schedule.*` deliveries answer `deferred`. Tickets 07 (kill switch) and 10 (follow-ups) aren't built.

## Rules (keep)

- **Do not call `endpoint_register`, `endpoint_rotate_secret` or `run_webhooks`** (they return secrets). Never paste or print secrets: the relay key (`SIMHOURS_RELAY_KEY`) and `NVIDIA_API_KEY` are in `.env` (gitignored); only print `.env` with values hidden. `!` commands land in the conversation, so secrets go in a separate terminal.
- **The developer starts, stops and restarts the harness** (`npm run build && npm start`). Commit and push before any restart (the gate refuses a dirty tree or an unpushed commit; `records/` is excluded). Don't restart during a graded run. Never copy `workdir/harness.db` while it runs.
- The desk runs as plain Node with types stripped: **no TypeScript parameter properties**.
- Sim Hours ids: endpoint agent `2998b627-2ed8-43d9-85b4-716836f15563` (relay); contract-check assignment `f11de1e0-e498-4ab1-a1eb-828ba7622c5d` (practice, `factory-contract-check`); **Halden Trail `7a243195-b2b5-4e63-b48c-8d0961ebd4ed`** (`halden-trail`, graded, 5 attempts); Larkspur Pantry `5cd91845-9397-470c-8821-df54c97ca6e7` (due 2026-12-19).

## How work is done here

- The developer likes a short ordered task list before each step, plain words, and one task at a time.
- Use TDD at the seams (Seam A: front door + fake world; Seam B: `decide()`), typecheck often and run the full suite (about 60 s) before committing. Update the issue file and ADRs (now 0001–0009), then commit to `main` and push.
- Stack: Node 24, TypeScript, vitest, `@modelcontextprotocol/sdk`, Hono, `node:sqlite`, zod.

## After the graded run (if time allows)

- Debrief walkthrough for the Parrot interview: one delivery (relay item → `Deliveries` → live desk → desk services → world calls → stored decision → answer) and the change order (ledger stages, policy file, switch, report).
- Fix whatever the debrief shows. A second graded attempt only if the developer asks.
- Extras: `schedule.daily_summary`, ticket 07 kill switch, ticket 10 follow-ups, and ticking issue 09 properly.
