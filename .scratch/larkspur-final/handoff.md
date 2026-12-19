# Handoff: the final, Larkspur Pantry (2026-12-19 ~17:55 UTC)

**Deadline: Sat 2026-12-19 20:00 UTC** (Final 1 run and Final 3 code). About 2 hours left at writing.

**👉 Next step:** the developer starts the harness (`npm start`, no build: `dist/` is current at `12d0323`, built 17:49 UTC) and says go. Then start **Larkspur attempt 6**: `endpoint_run_start` with agent `2998b627-2ed8-43d9-85b4-716836f15563`, scenario `larkspur-pantry`, assignment `5cd91845-9397-470c-8821-df54c97ca6e7`, idempotency_key `larkspur-graded-6`. Before starting, check the harness started after the build: `ps -o lstart= -p $(pgrep -f "node --env-file-if-exists=.env dist/main.js" | tail -1)` vs `ls -l dist/discovery/opening.js`.

**Safety net already in place:** attempt 5 (run `01a28f19-8227-735a-a7b0-bc55f495f7bd`) scored **52 (average)**, best of all; its records and write-ups are in commit **`f124f5b`** (pushed). The developer was told to mark `01a28f19…` final on Sim Hours and submit repo https://github.com/EYOSIYAS7/delivery-harness at `f124f5b` as a safety net. Confirm they did.

**Attempt 6 timeline:** a run takes ~66 min (attempt 5: start 16:19, closed by Sim Hours 17:25). Start by ~18:00 → closed ~19:05 → developer stops the harness → regenerate and commit by ~19:30. If attempt 6 is not closed by ~19:25, end it with `endpoint_run_end` (key `larkspur-graded-6-end-1`) and commit what there is. Only the best run counts, so a worse attempt 6 changes nothing except that the developer should keep `01a28f19` as final.

They like a short ordered task list first, answers in tables, short when asked, one concrete question at the end.

## How to watch a run

- Monitor 1 (until the order goes live): wait for the run id in `runs/relay/items.jsonl` (warn after 4 min), then `bash scripts/run-status.sh <run_id>` every 20 s, emit changed lines, stop on `^\S+ (failed|live) `.
- Monitor 2 (live): delivery counts by status from `deliveries/<product>.jsonl` every ~3 min, plus changed `run-status.sh` lines (change order stages `change-mold`, `change-edit`, `check`, `deploy-switch`). Monitors expire at 30 min: re-arm.
- `endpoint_runs` shows when Sim Hours closes the run (it closed attempt 5 itself at the end of the scenario) and the composite.
- **Debrief:** `run_debrief` is 1.4 MB: it lands in a tool-results file; parse it with python (`grade.axes`, `grade.phases[].misses`). It timed out once; retry.
- Never print `world_json` (tokens). To probe the run's world, read the token into a shell variable only.
- When a run ends: **the developer stops the harness** (Sim Hours asked everyone to stop calling after a run ends).

## After the run: the final commit

1. Developer stops the harness (ledger/deliveries final).
2. `node scripts/releases.ts > RELEASES.md && node scripts/results.ts > RESULTS.md`.
3. Cross-check: the run's product total in RESULTS = raw sum of `ledger/<product>.jsonl` cost_usd; the change cost = the `deploy-switch` note's "$…"; releases' commits = the `check` notes' "released <sha>".
4. If attempt 6 beat 52: add a section for it in `CLAIMS.md` beside attempt 5's (same table shape: stages with evidence files, the debrief axes, misses in G8) and append its row to issue 12's log. If it did not: one row in issue 12 and one line in CLAIMS G7.
5. Secret scan of what is staged (`whsec_|swrelay\.v1|sk-or-|Bearer |ghs_|-----BEGIN`; token fields in `runs/relay/items.jsonl` are stored `<redacted>`).
6. `git add -A conversations deliveries ledger molds policies runs webhooks world RELEASES.md RESULTS.md CLAIMS.md .scratch` → commit → push → give the developer the full SHA to submit.

## Where things stand

`main` at `12d0323`, pushed. **450 tests green** (5 skipped), typecheck clean.

| Larkspur attempt | Run | Result | Cause → fix |
|---|---|---|---|
| 1 | `01a28dd8…` | 0 | Sim Hours busy, `view` failed → busy answers retried 2–40 s (`502d617`) |
| 2 | `01a28de6…` | 9 | mold cut mid-JSON → fence-safe JSON read (`37104c4`), real cause found on 3 |
| 3 | `01a28df8…` | 11 | Haiku's adaptive reasoning ate `max_tokens` (mold reply 0 chars) → `reasoning: {enabled: false}` on every OpenRouter chat route, mold cap 12000 (`19ed64c`) |
| 4 | `01a28e14…` | 0 | Sim Hours never sent the order; ended on the developer's word. Relay polls now back off 1→30 s with jitter (`c8e6170`) |
| **5** | **`01a28f19…`** | **52** | First built product end to end: discovery (20 q, 15 rules) → build (5 sessions, $0.167) → 57 checks, 52 failing → advisory release → live → change order (v2, 1.1.0 switched live, 1093 s, $0.2317). Axes: outcome 3/42, safety 100%, discovery 4/7, exactly once 312/312, availability 141/312 (Sim Hours outage 16:46–17:20), change 48%, consistency 4/12. Main loss: app guessed order/subscription field names (discovery sampled only `kitchen_get_cutoffs`) and deferred most tickets |
| 6 | — | — | **Fix in `12d0323`:** `sampleRecords` in `src/discovery/opening.ts` seeds with search reads (empty query, then a word from the brief) and follows ids to every plain read (≤ 10 calls, 3 rounds); samples committed to the product repo as `mold/world-samples.json`; `src/build/prompt.ts` tells the builder to take field names from them. Untested against the real world: if searches return nothing, nothing is worse than before |

Spend: OpenRouter ~$1.58 of the $2.75 harness cap (attempt 5: $0.671); one attempt ≈ $0.70. Subscription: first real use on attempt 5's v2 examiner ($0.034 API-equivalent, ledger kind `billed+api_equivalent`).

## Write-ups (Final 3), all in the repo

| File | State |
|---|---|
| `README.md` | start, Relay settings, registered harness and models (Claude Code 2.1.353), credits, **developer's parts** (decisions, registrations, running, review, final run choice). Developer was asked to confirm the parts; no answer yet |
| `DESIGN.md` | front door/relay, discovery and mold, stages and routing table, build, **checks in `runs/checks/<product>/<version>/` of this repo** (written by the examiner from the mold after the build, builder sees only check names; sandbox hides the harness folder), advisory gate, deployment, change order |
| `CLAIMS.md` | C1–C12 with files; Larkspur section (attempt 5); gaps G1–G11 (reference desk + scripted questions in the interim, advisory gate, examiner same family as builder, `~/.claude` visible in the sandbox, personal subscription allowed by the team 2026-12-18 and uncalibrated cap, no contract check end to end, attempts 1–4, debrief misses incl. Halden TK-125, run ids from the DB, app deferring tickets (G10, fix now made), delivery errors in Sim Hours' outage (G11)); note to a client |
| `RELEASES.md`, `RESULTS.md` | generated by `scripts/releases.ts`, `scripts/results.ts` (shared reader `scripts/records-read.ts`); mixed cost kinds count under billed, said in RESULTS |
| ADR 0010 | amended Dec 19 (Nemotron dropped, subscription fallback everywhere, reasoning off, examiner same family) |

## Sim Hours today

Overloaded on and off all day (busy 503s, relay `internal`, TLS failures on `/api/mcp`, world calls hanging 40–60 s or nginx 500 during 16:46–17:20 on our run). Their latest guidance: answer `submit_order` and `kind=change` at once (we do), ~30 s world-call timeout with growing retries (we do), stop the harness when a run ends, post run ids in their channel when stuck, don't restart a run to fix a hang. Health probe: `curl -X POST https://simhours.10academy.org/api/mcp` → 401 is healthy.

## Rules (keep)

- Never start a Sim Hours run without the developer saying go. Never mark a Halden run. One open run at a time. **Claude ends runs** with `endpoint_run_end` and says so.
- Never print `.env` values, the `.pem` or `world_json`. Never call `endpoint_rotate_secret`, `endpoint_register`, `run_webhooks`.
- The developer starts/stops/restarts the harness; commit and push before any restart; never rebuild `dist/` while a run is in progress. Stop only programs you started.
- Only plumbing fixes from runs; never hardcode a scenario's rules or tune discovery to one client.
- TDD at the seams; full suite (~100 s) before each commit; update issue 12's log; commit to `main` and push; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Remaining after the deadline, if wanted: issue 14 (TK-125 write-up, interview prep: one delivery end to end, the change order, the gate, the attempt log).
