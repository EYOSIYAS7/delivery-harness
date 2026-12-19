# Handoff: the final, Larkspur Pantry (2026-12-19 ~10:00 UTC)

**Deadline: Sat 2026-12-19 20:00 UTC** (Final 1 run, Final 3 code). About 10 hours left at writing.

**👉 Next step:** the developer restarts the harness (it must run `ba49819` or later; `npm run build` is done, `dist/` is current) and says go. Then start **Larkspur graded attempt 1**: `endpoint_run_start` with agent `2998b627-2ed8-43d9-85b4-716836f15563`, scenario `larkspur-pantry`, assignment `5cd91845-9397-470c-8821-df54c97ca6e7`, idempotency_key `larkspur-graded-1`. The 10:00 stop rule for contract checks is reached: Claude recommended Larkspur next; the developer had not answered (Larkspur vs one more contract check) when the session ended. Ask once, then go on their word.

How to run it (same as the contract checks):
- Before starting, check the harness was restarted after the last build: `ps -o lstart= -p $(pgrep -f "node --env-file-if-exists=.env dist/main.js" | tail -1)` against `ls -l dist/gate/gate-stages.js`.
- Watch with a Monitor: wait until the run id appears in `runs/relay/items.jsonl` (Sim Hours sometimes sends the order 2–3 min late), then `bash scripts/run-status.sh <run_id>` every 15 s, emitting only changed lines, stopping on `failed|live|delivered`. `scripts/run-status.sh` reads every `ledger/*.jsonl` line whose `run_id` matches, so it works for Larkspur as is.
- Within the first minute, `world/<run>/view.json` should exist and `conversations/<run>/…jsonl` should show answers.
- **Never print `world_json`** from `workdir/harness.db` (tokens, webhook secrets). The door probe reads the token into a shell variable only.
- **Claude ends runs** with `endpoint_run_end` (idempotency key `…-end-N`) as soon as an order is dead, and says so. The developer does not click End.
- Larkspur: best of 6 counts; the developer marks the final run. Each run ~1.5–2 h (build phase limit ~2 h; Claude Code ≤ 45 min).

They like a short ordered task list first, answers in tables, short when asked, one task at a time, one concrete question at the end.

## Where things stand

`main` at `ba49819`, pushed to https://github.com/EYOSIYAS7/delivery-harness. **437 tests green** (5 skipped: opt-in real-model smoke), build and typecheck clean. Uncommitted: `runs/relay/items.jsonl` and the untracked run records (`ledger/ conversations/ deliveries/ molds/ policies/ world/ webhooks/ runs/`): commit them after the runs.

| Issue | State |
|---|---|
| 01–10 | ✅ done and pushed |
| **12a** contract-check practice | **15 attempts, none end to end**; per-attempt log in issue 12. Best: attempt 15 reached the gate's practice reset (after an advisory release). Never run for real: deploy, `mark_build_complete`, live deliveries, the change order, `report_change_live`. |
| **12b** Larkspur | not started; next |
| 13 write-ups, 14 TK-125 + interview prep | not started (see below) |

Spend this week: ~$0.55 of the $3 OpenRouter key (harness cap $2.75); subscription: one test call (~$0.001 API-equivalent).

## Changes made on Dec 19 (all pushed, each with tests)

| Commit | Change | Found on |
|---|---|---|
| `09f9708` | GitHub API calls and pushes retry temporary failures (1, 3, 9 s); a creating POST retries only as look-up-then-create | 9 |
| `463ee06` | `errorMessage` names the cause (`fetch failed (UND_ERR_…)`) | 9 |
| `1d3bfaa` | `src/network.ts`: every fetch gets 30 s to connect (`HARNESS_CONNECT_TIMEOUT_MS`); ~1 in 15 connections to Sim Hours took ~19 s on this network | 10 |
| `7dade2d` | Delivery kinds from the Factory contract (`src/discovery/contract-kinds.ts`, in `finishMold`): `ticket.created` {ticket_id, order_id} always, `schedule.<job>` {job}; harness tool names and webhook events dropped. The examiner refuses cases with other kinds or extra payload fields; `checks-report.json` keeps each check's failures and answers | 10 |
| `7a77446` | `view` retried; with nobody to ask, discovery fails at once and names what could not be read | 11 |
| `635e219` | A blank currency becomes `XXX` with a note | 12 |
| `c464a58` | Model calls retry after 1, 3, 9, 27 s (DNS blips) | 13 |
| `4cf36cf` | **Nemotron dropped** from every chain; **subscription behind OpenRouter for discovery, examiner and reader** (`src/models/claude-code-chat.ts`: `claude -p`, no tools, empty folder; live-tested 2.7 s); case regexes: leading `(?i)` dropped, bad patterns refused | 14 |
| `ac84fda` | **Advisory gate** (developer's decision): when checks cannot all pass, the examiner fails, or a rule has no check, the best version after the repairs is released; note starts `ADVISORY GATE:`; build record `checks.advisory` with failing ids. `HARNESS_GATE=blocking` restores blocking | 14 |
| `694fa72` | Planner reply cap 1500 → 6000 tokens (it was cut off mid-JSON) | 15 |
| `ba49819` | Practice calls retry Sim Hours' `internal`; under the advisory gate practice failures are recorded and do not stop the release; smoke test reads a practice order only where `payments_find_orders` exists; advisory release note no longer claims the checks passed | 15 |

## Decisions (keep)

- **Models now:** every chat stage (discovery, examiner, reader) = OpenRouter Haiku 5.5 → subscription `claude -p` Haiku. implement = Claude Code on OpenRouter Haiku → subscription Haiku → Sonnet; change_edit = OpenRouter Haiku → subscription Haiku. **No Nemotron** (malformed JSON, failed lookups, 6.5-min answers). The examiner is the builder's family now: disclose in `CLAIMS.md`; update `docs/adr/0010`.
- **Advisory gate is on by default** (a graded run with no deployed app scores nothing). Every failing check stays in `runs/checks/<product>/<v>/checks-report.json` and the ledger: disclose in `CLAIMS.md`/`DESIGN.md`.
- **Subscription cap 12%** of the developer's weekly Pro limit (`SUBSCRIPTION_CAP_USD` $1.50 API-equivalent, uncalibrated). The developer is to run `/usage` before and after the Larkspur run. The subscription is now authorised as fallback for every stage.
- **Only plumbing fixes** from contract-check runs: each must also matter on Larkspur. Never tune discovery to `sam`, never loosen the examiner's judge, never hardcode scenario rules. The examiner's exact free-text `args` (e.g. a pinned `reason`) was handled only in its prompt, not by loosening the judge.
- Relay key: not rotated (developer asked; no reason found). Never call `endpoint_rotate_secret`, `endpoint_register`, `run_webhooks`.

## What to watch on Larkspur

- **This network is flaky** (dropped and slow connections, a short DNS outage, Sim Hours' own 502 outage ~09:05–09:30 UTC). The harness now retries everywhere; a long outage mid-run can still hurt. A steadier connection helps.
- **Sim Hours' API** returned 502 for ~25 min today: if a start hangs, probe `curl -X POST https://simhours.10academy.org/api/mcp` (healthy: 401).
- Untested stages: deploy (`deploy-health`, `deploy-release`, `mark_build_complete`), live deliveries through the deployed app and the reader on the subscription fallback, webhooks (`approval.decided`, `refund.settled`), the change order and `report_change_live`. Read each failure's note first; `checks-report.json` now gives reasons per check.
- The smoke test's team chat post uses the mold's first channel, else Halden's `refund-approvals` (`SMOKE_CHANNEL` in `src/gate/gate-stages.ts`); under the advisory gate a failure there no longer blocks.
- Attempt 14's gate failures for reference: the app called `payments_refund` without `reason` (HTTP 500); a credit read as 80000 for 800; the examiner expected actions the mold did not name (R4 reply/merge, R6 daily-summary post). Repair rounds fix little because the builder sees only check names and rules (by design).

## Remaining work, in order

1. Larkspur attempt 1 on the developer's go; fix plumbing between attempts (commit, push, rebuild, ask for a restart); further attempts while time allows (≥ 2 h each; last start by ~17:30 UTC).
2. The developer marks the best Larkspur run.
3. **13 write-ups** while runs wait: `README.md`, `DESIGN.md`, `CLAIMS.md` (the Dec 18–19 attempt log as evidence of failure handling; advisory gate; examiner same family; `~/.claude` visible in the builder sandbox; personal subscription allowed by the team), `scripts/releases.ts` → `RELEASES.md`, `scripts/results.ts` → `RESULTS.md` (from ledger/deliveries after the runs). Update ADR 0010 for the model change. Issue 13 lists contents.
4. **14** TK-125 + interview prep.
5. Commit the run records after the runs.

## Rules (keep)

- Never start a Sim Hours run without the developer saying go. Never mark a Halden run. Sim Hours allows one open run at a time.
- Never print `.env` values or the `.pem`. The developer starts/stops/restarts the harness; commit and push before any restart; do not rebuild `dist/` while a run is in progress. Stop only programs you started.
- No TypeScript parameter properties where Node runs with type stripping.
- TDD at the seams; full suite (~90 s) before each commit; update issue 12's log; commit to `main` and push; trailer `Co-Authored-By:` with the model that wrote the change `<noreply@anthropic.com>`.
- Ids: relay endpoint agent `2998b627-2ed8-43d9-85b4-716836f15563`; Larkspur assignment `5cd91845-9397-470c-8821-df54c97ca6e7` (6 attempts, due 2026-12-19 20:00 UTC); contract-check assignment `f11de1e0-e498-4ab1-a1eb-828ba7622c5d` (keys `12a-first-real-build-1..15` used); Halden `7a243195-…` (final run `01a27fd9` scored 94).
- `endpoint_check` counts toward a daily cap: use sparingly. `runs/relay/items.jsonl` is the first place to look when an order seems not to arrive.
