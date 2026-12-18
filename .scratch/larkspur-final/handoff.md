# Handoff: the final, Larkspur Pantry (2026-12-18 ~13:00 UTC)

**Deadline: Sat 2026-12-19 20:00 UTC** (Final 1 run, Final 3 code; Final 2 sandbox is cancelled). About 31 hours left at writing.

**👉 Next step:** issue **12a** (contract-check practice run: needs the developer's go, a Sim Hours attempt and a first real build), or 13 (write-ups) meanwhile. 03, 04, 07, 08 (a and b), 09 and 10 are done (see their issue files); 07's first real build waits for the developer (`HARNESS_SUBSCRIPTION=claude-code` in `.env`, `/usage` before and after) or the OpenRouter key. Ask the developer before starting; they like a short ordered task list first, answers in tables, one task at a time.

Spec: `spec.md`. Issues: `issues/NN-*.md` (status lines are current). Briefs outside the repo in `../briefs/`: `larkspur-pantry.md` (scenario briefing), `larkspur-world.md` (World Viewer: all six services, every tool, the quirks), `trp2_week_2_final_submissions_and_rubrics.md`, `factory-contract-v1.md`, `Session-2-MCP-Clients.pdf` (course slides on MCP clients: retries, keys, untrusted text; our code already matches them).

## Where things stand

`main` at `1142ce6`, pushed to https://github.com/EYOSIYAS7/delivery-harness. **301 tests green**, build and typecheck clean. Uncommitted: only the interim run records under `records/` (the developer's to commit).

| Issue | State | What exists |
|---|---|---|
| 02 Model routes | ✅ `2b584b9`, `fcdfb58` | `src/models/`: router with per-stage chains, caps per account, fallbacks, cost kind (`billed`/`api_equivalent`/`free`). ADR 0010 (amended). Smoke-tested on NVIDIA and the subscription. |
| 05 GitHub App | ✅ `c7a49c6` | `src/github/github-app.ts`. Org **`eyosiyas-factory`**, App **`eyosiyas-delivery-harness`**. Smoke repo https://github.com/eyosiyas-factory/harness-smoke (commit and issue show `eyosiyas-delivery-harness[bot]`, type Bot). Settings in `.env` (`GITHUB_APP_*`, `GITHUB_ORG`); key at `~/.config/delivery-harness/github-app.pem`. |
| 06 App runtime | ✅ `259cda1` | `runtime/` (no packages, Node type stripping, `.ts` imports; own `runtime/tsconfig.json`). `runtime/README.md` is the builder's guide. Desk services gained `POST /model` (router's `reader` stage). Reference desk NOT rewired (left as scaffolding); proven with `test/fixtures/example-product`. |
| 08a Fake world | ✅ `1142ce6` | `src/examiner/`: `check-case.ts` (zod case format, must name its rule; `money` flag), `case-world.ts`, `judge.ts`, `check-services.ts`. |
| 03 Fake Larkspur world | ✅ `c1b00fc` | `test/fake-larkspur-world.ts`, `test/larkspur-world.test.ts` |
| 04 Discovery for any client | ✅ (this update's commit) | `src/discovery/`: opening reads, model planner (≤45 of 60), mold.json+md validated against the conversation; scripted model in tests; opt-in real-model smoke |
| 07 Build stage | ✅ (this update's commit) | `src/build/`: repository, issues, per-issue Claude Code sessions in a bubblewrap sandbox, commits as the App, per-commit ledger lines, product tests before the gate. Tested with a scripted builder and local git; not yet with real Claude Code or GitHub |
| 01 Records at the root | ✅ | `ledger/ conversations/ deliveries/ molds/ policies/ world/ webhooks/` at the root, `runs/` for builds, checks, changes and relay; ledger line has every figure (`scripts/migrate-ledger.ts` migrated the old ones) |
| 11, 12, 13, 14 | open | See `spec.md` "Order of work" and the detailed list below. | See `spec.md` "Order of work" and the detailed list below. |

## Remaining work, in order (estimates)

1. **03** Larkspur test data on the case world: 4 people with scripted answers, the six services' tools from `larkspur-world.md`, tickets (skip, swap, pause, cancel, address, missing, spoiled, office order, hidden instruction), orders/subscriptions with tz, approval, refund.settled, packing report, change order. ~1 h
2. **04** Discovery for any client: read view, tools (both tokens), policy pages, practice samples; model picks next question + person (≤45 of 60); log to conversations; model writes mold (`mold.json` + `mold.md`, every rule cites person + question #, gaps marked DEFAULT with reason); zod-validated. Replaces `src/discovery/halden-trail.ts` scripting. ~3 h
3. **07** Build stage: GitHub App repo, commit mold + runtime (labelled harness commit), plan issues from the mold, Claude Code headless writes `src/product.ts` + tests (read only inside the repo, turns/time capped), commits name issue + run, ledger line each, push, close issues. ~3–4 h
4. **08b** Examiner (NVIDIA, different family from builder) writes cases from the mold + fixed contract checks; gate spawns the built app per case against CheckServices; money cases twice; planted bugs recorded; failing check names (never cases) back to builder ≤2 rounds; checks stored in `workdir/checks/`. ~3–4 h
5. **09** Deploy built version (DeskProcesses command per version; release record names product repo + commit). ~1.5 h
6. **10** Change order on a built product (mold v2 → checks → Haiku edit → gate → switch → `report_change_live`). ~2 h
7. **12a** Contract-check practice run through the new pipeline (91 attempts left). Then **11** Halden dry run (may use a real Halden run, 2 left, **never mark it**). Then **12b/c** Larkspur runs (5 attempts, best counts).
8. **01** records at repo root, **13** write-ups (generated RELEASES/RESULTS; README, DESIGN, CLAIMS), **14** TK-125 write-up, interview prep.

## Decisions (keep)

- **Models (ADR 0010, amended):** implement and change_edit → Claude Code on OpenRouter Haiku 5.5, fallback subscription Haiku then Sonnet; discovery → OpenRouter Haiku, fallback NVIDIA; examiner → NVIDIA Nemotron (different family from builder), fallback OpenRouter Haiku; reader → NVIDIA, fallback OpenRouter Haiku. **OpenRouter key not given yet** (team will provide; $3 limit, cap $2.75). Until then builds use subscription Haiku, discovery NVIDIA.
- **Subscription cap: 12% of the developer's weekly Pro limit** (week was 42% used on Dec 18, resets Dec 22 03:00 UTC, after the deadline). `SUBSCRIPTION_CAP_USD` starts at $1.50 API-equivalent; calibrate on the first subscription build: developer runs `/usage` before and after.
- The team allowed a personal subscription (developer confirmed); cite in `CLAIMS.md`.
- `--bare` never reads the OAuth login: subscription sessions run without it. Each Claude Code session carries ~14k tokens of fixed context.
- Builder sessions get only PATH/HOME/USER/LANG/LC_ALL/TMPDIR/SHELL/TERM/XDG_CONFIG_HOME: no secrets.
- Larkspur build phase limit ~2 h (developer's understanding): give Claude Code ≤45 min.
- The World Viewer page may be used for tests and design (instructors know); never script Larkspur's questions or rules into the harness.
- Larkspur commits only during a Larkspur run (after Fri 06:00 UTC, automatic now).

## Rules (keep)

- **Never start a Sim Hours run without the developer saying go.** Never mark a Halden run. Never call `endpoint_register`, `endpoint_rotate_secret`, `run_webhooks` (secrets).
- Never print `.env` values or the `.pem`. The developer starts/stops/restarts the harness (`npm run build && npm start`); commit and push before any restart.
- No TypeScript parameter properties anywhere that Node runs with type stripping (runtime, desk, products).
- TDD at the seams; run the full suite (~55 s) before each commit; update the issue file; commit to `main` and push.
- Sim Hours ids: relay endpoint agent `2998b627-2ed8-43d9-85b4-716836f15563`; Larkspur assignment `5cd91845-9397-470c-8821-df54c97ca6e7` (`larkspur-pantry`); contract-check `f11de1e0-e498-4ab1-a1eb-828ba7622c5d`; Halden `7a243195-b2b5-4e63-b48c-8d0961ebd4ed`.

## Waiting on the developer

| Item | Status |
|---|---|
| Add `HARNESS_SUBSCRIPTION=claude-code` to `.env` | **Not done yet** (checked 13:00 UTC) |
| OpenRouter key → `.env` `OPENROUTER_API_KEY` | Team hasn't given it |
| `/model sonnet` for development sessions to save the weekly limit | Developer kept Opus |
| `/usage` before and after the first subscription build | When 07 runs |
| Say go for each Sim Hours run; mark the final Larkspur run | Saturday |
