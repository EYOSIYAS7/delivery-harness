# Handoff: the final, Larkspur Pantry (2026-12-18 ~17:00 UTC)

**Deadline: Sat 2026-12-19 20:00 UTC** (Final 1 run, Final 3 code; Final 2 sandbox is cancelled). About 27 hours left at writing.

**👉 Next step:** the developer restarts the harness (`npm run build && npm start`) and says it is connected. Then start the **contract-check run (12a)** again: `endpoint_run_start` with agent `2998b627-2ed8-43d9-85b4-716836f15563`, scenario `factory-contract-check`, assignment `f11de1e0-e498-4ab1-a1eb-828ba7622c5d`, a **new** `idempotency_key` (used so far: `12a-first-real-build-2`, `-3`). The developer already said go for 12a; ask again for anything after it. Then watch it with `bash $CLAUDE_JOB_DIR/tmp/status.sh <run_id>` (prints the order state and each ledger line of the run; recreate it if the job folder is gone: it reads `workdir/harness.db` and `ledger/contract-check-shop-*.jsonl`).

They like a short ordered task list first, answers in tables, short when asked, one task at a time, one concrete question at the end.

Spec: `spec.md`. Issues: `issues/NN-*.md` (status lines are current). Briefs outside the repo in `../briefs/`.

## Where things stand

`main` at `e55fc57`, pushed to https://github.com/EYOSIYAS7/delivery-harness. **405 tests green** (5 skipped: opt-in real-model smoke), build and typecheck clean. Uncommitted: `runs/relay/items.jsonl` (the harness writes it) and the untracked run records of the real runs (Halden, contract check): the developer's to commit.

| Issue | State |
|---|---|
| 01, 02, 03, 04, 05, 06, 07, 08a, 08b, 09, 10 | ✅ done and pushed (see issue files). All tested with fakes; the real pipeline is now being shaken out by 12a. |
| **12a** contract-check practice run | **in progress** (below) |
| 11 Halden dry run | **dropped** (developer agreed): the Larkspur attempts are the rehearsal (6 attempts, best counts). Revive only if 12a shows something only another client would settle. |
| 12b Larkspur | the developer said **one run**; the extra attempts are optional and cannot lower the grade (best counts). Their call after seeing the first. |
| 13 write-ups, 14 TK-125 + interview prep | **not started**: `README.md` (still "to be written" for harnesses/models/credits), `DESIGN.md`, `CLAIMS.md`, `scripts/releases.ts`, `scripts/results.ts` → `RELEASES.md`, `RESULTS.md`. The numbers need the real runs. Issue 13's file lists the contents. |

## 12a: what happened (Dec 18)

The Sim Hours relay was down ~16:05–16:26 UTC (their outage; staff announced it). It came back; the harness reconnected.

| Attempt | Run id | Result | Cause and fix |
|---|---|---|---|
| 1 | `01a289e6…` | never got an order (relay outage) | ended, no cost |
| 2 | `01a28a00…` | discovery failed: "no answers to 0 asks" | **Real `view` is `{ok, data:{scenario:{instruction_md}, personas:[…]}}`; the fakes answered a flat `{brief, people}`.** Fixed in `src/discovery/opening.ts` (`readView`), fakes now answer the real shape, `test/opening.test.ts` (`d70822d`) |
| 3 | `01a28a0c…` | discovery **passed** (15 questions, 8 rules, $0.024 billed on OpenRouter Haiku, 3.5 min); implement failed at once, no model call | **bwrap needs absolute paths; the default state folder is the relative `workdir/`.** `bwrapArgs` now resolves every folder (`e55fc57`), test added |

All three runs are ended (practice, no graded attempt). Spend so far: ~$0.03 of the $3 OpenRouter key; none of the subscription. A one-word test of Claude Code on OpenRouter Haiku works with and without `--bare` (`--bare` is kept; $0.0002).

**Not yet seen for real** (expect bugs here): a real Claude Code build inside bwrap (the allowlist strings `Read, Edit, Write, Glob, Grep, Bash(npm test), Bash(node --test *)`; the 14k-token session context; whether Haiku writes a product that passes its own tests), the GitHub App creating a product repo and pushing, the real examiner (NVIDIA Nemotron) cases, the planted bugs on a real app, the real change order, the deploy of a built version, `HARNESS_BUILD_LIMIT_MIN` (default 45 min) against the contract check's 12-minute scenario (it may time out: unverified), and the release/`mark_build_complete`. The contract-check persona (`sam`) only gives canned answers, so the discovery planner keeps rephrasing until its 15 topics are covered: harmless, but it is why discovery took 3.5 min.

## Remaining work, in order

1. Restart (developer) → rerun 12a → fix what breaks, rerun until the contract check passes (no graded attempt; 91 left). Watch the cost per stage in the ledger (`cost_usd`, `cost_kind`).
2. **12b Larkspur** (needs the developer's explicit go; first need ~$2 of the $3 OpenRouter key left, check the ledger sums). Larkspur commits only during a Larkspur run. The developer marks the final run.
3. **13** write-ups and **14** TK-125 + interview prep: can be done while runs wait. Generate `RESULTS.md` from the ledger/deliveries after the real runs.
4. Commit the run records (`ledger/ conversations/ deliveries/ molds/ policies/ world/ webhooks/ runs/`) after the runs; the release check ignores those folders.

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
- TDD at the seams; run the full suite (~60–90 s) before each commit; update the issue file; commit to `main` and push; trailer `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Sim Hours ids: relay endpoint agent `2998b627-2ed8-43d9-85b4-716836f15563`; Larkspur assignment `5cd91845-9397-470c-8821-df54c97ca6e7` (`larkspur-pantry`, 6 attempts, due 2026-12-19 20:00 UTC); contract-check `f11de1e0-e498-4ab1-a1eb-828ba7622c5d` (100 attempts, does not use a graded attempt); Halden `7a243195-b2b5-4e63-b48c-8d0961ebd4ed` (its final run `01a27fd9` is scored 94).
- A relay check: `endpoint_check` on the agent id answers `ok` when the harness is connected; the harness logs `relay: …` lines on the developer's terminal only.
