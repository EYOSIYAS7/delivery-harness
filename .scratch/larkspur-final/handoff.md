# Handoff: the final, Larkspur Pantry (2026-12-18 ~18:30 UTC)

**Deadline: Sat 2026-12-19 20:00 UTC** (Final 1 run, Final 3 code; Final 2 sandbox is cancelled). About 25 hours left at writing.

**👉 Next step:** the developer checks the Sim Hours staff channel for an outage of the world door (see attempt 8). The harness is **still running** with all fixes built in (no restart needed unless the code changes). No run is open. When the developer says go: `endpoint_run_start` with agent `2998b627-2ed8-43d9-85b4-716836f15563`, scenario `factory-contract-check`, assignment `f11de1e0-e498-4ab1-a1eb-828ba7622c5d`, idempotency_key **`12a-first-real-build-9`** (1–8 are used). Within the first minute, check the world door answers an authenticated request (curl below); if it hangs, end the run at once.

Watch with `bash scripts/run-status.sh <run_id>` under a Monitor (emit on change, stop on `failed`). It prints `select order_id,state,stage,note from orders where run_id=?` from `workdir/harness.db` (read-only, `node:sqlite`) and each line of `ledger/contract-check-shop-*.jsonl` whose `run_id` matches (stage, outcome, model, tokens, cost_usd, cost_kind, duration, note). **Never print `world_json`**: it holds the run's tokens and webhook secrets (it was printed once on Dec 18 for attempt 6, an expired failed run; nothing left the session).

Door probe (token read from the db into a shell variable, never echoed): POST `{"jsonrpc":"2.0","id":1,"method":"initialize",...}` to `https://simhours.10academy.org/api/mcp` with `authorization: Bearer <factory_token>`, `accept: application/json, text/event-stream`, `--max-time 30`. Healthy: an answer in about 1 s. Broken (attempt 8): no answer in 70 s, while the same POST without a token gets 401 in under 1 s.

**Who ends runs:** Claude ends runs with `endpoint_run_end` and says so; the developer does not click End meanwhile (attempt 7 was lost to a double end). The developer still says go for every start.

They like a short ordered task list first, answers in tables, short when asked, one task at a time, one concrete question at the end.

Spec: `spec.md`. Issues: `issues/NN-*.md` (status lines are current; issue 12 holds the per-attempt log). Briefs outside the repo in `../briefs/`.

## Where things stand

`main` at `4ef0c0e`, pushed to https://github.com/EYOSIYAS7/delivery-harness. **412 tests green** (5 skipped: opt-in real-model smoke), build and typecheck clean. Uncommitted: `runs/relay/items.jsonl` (the harness writes it) and the untracked run records (Halden, contract checks): the developer's to commit after the runs.

| Issue | State |
|---|---|
| 01–10 (incl. 08a, 08b) | ✅ done and pushed |
| **12a** contract-check practice run | **in progress**: 8 attempts, best reached the examiner (attempt 4). Log in issue 12. |
| 11 Halden dry run | **dropped** (agreed, and re-confirmed Dec 18): same pipeline as the contract check, nothing new. Revive only if 12a shows something only a richer client would settle (e.g. the Halden channel in the gate). |
| 12b Larkspur | the developer said **one run**; more attempts are optional (best of 6 counts). Needs the developer's explicit go and ~$2 left on the key. |
| 13 write-ups, 14 TK-125 + interview prep | **not started**: `README.md`, `DESIGN.md`, `CLAIMS.md`, `scripts/releases.ts`, `scripts/results.ts` → `RELEASES.md`, `RESULTS.md`. Issue 13's file lists the contents. |

## 12a attempts (Dec 18)

| # | Run | Reached | Cause → fix |
|---|---|---|---|
| 1 | `01a289e6…` | no order | Sim Hours relay outage |
| 2 | `01a28a00…` | discovery failed | real `view` shape → `d70822d` |
| 3 | `01a28a0c…` | implement failed | bwrap needs absolute folders → `e55fc57` |
| 4 | `01a28a1e…` | **discovery ✅** (17 q, 6 rules, $0.025, 3.9 min), **build ✅** (3 Claude Code sessions on OpenRouter Haiku in bwrap, $0.074, 6.4 min, pushed `eyosiyas-factory/contract-check-shop` `c54bc29` via the GitHub App), **examiner ❌** | Nemotron wrote malformed JSON; the router only fell back on thrown errors → `6f554f4`: `ModelRouter.chat(stage, req, accept)` refuses a reply that fails the check, books it, returns it in `rejected`, tries the next route; the examiner refuses JSON that does not parse into its case shape (so OpenRouter Haiku answers) |
| 5 | `01a28a43…` | no order | Sim Hours never sent `submit_order` |
| 6 | `01a28a59…` | failed 10 s in, "fetch failed" connecting to the world | → `0af9735`: `retryConnect` in `src/world/world-client.ts` (wired in `src/config.ts`) retries after 1, 3, 9 s on network errors, timeouts, 5xx, 429; never on 401/403/404 |
| 7 | `01a28a5e…` | first question | run ended by hand on the Sim Hours page (meant for 6) |
| 8 | `01a28a60…` | never connected: "MCP error -32001: Request timed out" ×4 | **Sim Hours' world door hangs on authenticated requests** (probe above). Their side; ended by Claude. |

Spend so far: ~$0.13 of the $3 OpenRouter key (almost all attempt 4); none of the subscription.

**Still not seen for real:** the examiner's cases on a real mold (now with the Haiku fallback), the gate running a built app, the planted bugs, the repair rounds, the deploy of a built version and `mark_build_complete`, live deliveries, the change order and `report_change_live`, `HARNESS_BUILD_LIMIT_MIN` (45 min) against the 12-min scenario. Not retried yet: a network failure on an individual world call mid-run (`ask_person` already retries once per question; retrying more could count twice against the 60-question limit: change only if seen).

## Why the contract check, and its limits (agreed with the developer, Dec 18)

- It is graded from outside only (protocol, world end state). The Dec 16 harness scored 100 with the hand-written reference desk and no builder/examiner: **its score says nothing about the builder, examiner or gate.** Those are graded in **Final 3 (code)**: products built by the harness, checks kept from builders, planted bugs, ledger, `RESULTS.md`, `CLAIMS.md`.
- Its value: a cheap real run of the whole pipeline, judged by **our ledger**, not by its score.
- **Only plumbing fixes from contract-check runs**: each must be one that would also break on Larkspur. Never tune discovery to `sam`'s canned answers, loosen the examiner, or hardcode its channels/rules. Flag any scenario-specific fix to the developer instead of making it. The fake Larkspur world in the suite guards against undoing Larkspur work.
- **Stop rule:** go to Larkspur once one contract check runs end to end, even at a low score. If it still cannot by about **Sat 10:00 UTC** (e.g. Sim Hours still broken), start Larkspur anyway: best of 6 counts, and each Larkspur run needs ~1.5–2 h.

## Remaining work, in order

1. Developer checks the staff channel → attempt 9 on go → probe the door in the first minute → fix only what breaks in our plumbing, rerun until one passes end to end (or the stop rule).
2. **12b Larkspur** on the developer's explicit go (assignment `5cd91845-9397-470c-8821-df54c97ca6e7`, key `larkspur-graded-N`). The developer marks the final run.
3. **13** write-ups and **14** TK-125 + interview prep while runs wait. Generate `RESULTS.md` from the ledger/deliveries after the real runs. Add the Dec 18 attempt log to `CLAIMS.md`/`DESIGN.md` as evidence of the harness's failure handling.
4. Commit the run records (`ledger/ conversations/ deliveries/ molds/ policies/ world/ webhooks/ runs/`) after the runs.

## Findings to carry (not fixed)

- **Halden channel in the gate:** the gate's practice smoke test posts to `refund-approvals`, a Halden Trail channel (`src/gate/gate-stages.ts`). The channel should come from `view` or the mold. Check whether it breaks the contract check or Larkspur.
- **Interim discovery questions:** replaced by issue 04; the old Halden-scripted file is no longer used by new products.
- **`~/.claude` is visible inside the builder sandbox** (the subscription login needs it): disclose in `CLAIMS.md`.
- **Old-ticket rule on a change order** rests on the builder's prompt and the examiner's check; the harness cannot enforce it in generated code.
- The ledger's older lines have `null` for route, token split, cost kind and run (migrated, nothing invented); their notes still name the old `records/…` paths.

## Decisions (keep)

- **Models (ADR 0010, amended):** implement → Claude Code on OpenRouter Haiku 5.5, fallback subscription Haiku then Sonnet; change_edit → OpenRouter Haiku, fallback subscription Haiku; discovery → OpenRouter Haiku, fallback NVIDIA; examiner → NVIDIA Nemotron (different family from the builder), fallback OpenRouter Haiku; reader → NVIDIA, fallback OpenRouter Haiku. **OpenRouter key is in `.env`** ($3 per week, resets Monday 03:00 Addis; harness cap $2.75). `HARNESS_SUBSCRIPTION` and `NVIDIA_API_KEY` are set too.
- **Subscription cap: 12% of the developer's weekly Pro limit** (week was 42% used on Dec 18, resets Dec 22). `SUBSCRIPTION_CAP_USD` starts at $1.50 API-equivalent; calibrate on the first subscription build: the developer runs `/usage` before and after. Do not spend the subscription without them.
- The team allowed a personal subscription (developer confirmed); cite in `CLAIMS.md`.
- `--bare` never reads the OAuth login: subscription sessions run without it. Builder sessions get only PATH/HOME/USER/LANG/LC_ALL/TMPDIR/SHELL/TERM/XDG_CONFIG_HOME: no secrets.
- Larkspur build phase limit ~2 h (developer's understanding): give Claude Code ≤45 min.
- The World Viewer page may be used for tests and design; never script Larkspur's questions or rules into the harness.
- Development model: **Sonnet** (saves the weekly limit); use Opus only for a hard bug.
- Records are at the repo root (issue 01); the ledger line shape is in `src/records.ts` (`LedgerLine`); `scripts/migrate-ledger.ts` brings old lines up.

## Rules (keep)

- **Never start a Sim Hours run without the developer saying go.** Never mark a Halden run. Never call `endpoint_register`, `endpoint_rotate_secret`, `run_webhooks` (secrets).
- Never print `.env` values or the `.pem`. The developer starts/stops/restarts the harness; commit and push before any restart. Stop only programs you started.
- No TypeScript parameter properties anywhere Node runs with type stripping (runtime, desk, products).
- TDD at the seams; run the full suite (~85 s) before each commit; update the issue file; commit to `main` and push; trailer `Co-Authored-By:` with the model that wrote the change (Sonnet 5.5 or Opus 5.5) `<noreply@anthropic.com>`.
- Sim Hours ids: relay endpoint agent `2998b627-2ed8-43d9-85b4-716836f15563`; Larkspur assignment `5cd91845-9397-470c-8821-df54c97ca6e7` (`larkspur-pantry`, 6 attempts, due 2026-12-19 20:00 UTC); contract-check `f11de1e0-e498-4ab1-a1eb-828ba7622c5d` (100 attempts, does not use a graded attempt); Halden `7a243195-b2b5-4e63-b48c-8d0961ebd4ed` (its final run `01a27fd9` is scored 94).
- A relay check: `endpoint_check` on the agent id answers `ok` when the harness is connected (it counts toward a daily cap: use sparingly); the harness logs `relay: …` lines on the developer's terminal only. `runs/relay/items.jsonl` shows every relay item the harness got (health, `submit_order`, deliveries): the first place to look when an order seems not to arrive.
- Sim Hours allows **one open run** at a time (`agent_runs_open_limit`).
