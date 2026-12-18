# 01: Records at the repository root, and ledger lines that carry every figure

**What to build:** `ledger/`, `conversations/` and `deliveries/` move from `records/` to the harness repository's root (Final 3 names them there), and each ledger line gains the fields `RESULTS.md` will add up: run, issue, product commit, tokens in and out, cost, and cost kind (`billed`, `api_equivalent`, `free`). Old lines are migrated, not rewritten by hand. See spec stories 1–2.

**Blocked by:** none

**Status:** done

- [x] Records are written under `ledger/`, `conversations/`, `deliveries/` (plus `molds/`, `world/`, `webhooks/`, `policies/` beside them, or under one `records/` folder linked from the root: decide in the issue and say so in `DESIGN.md`).
- [x] Existing interim and practice records are moved with `git mv` so history stays.
- [x] A ledger line has: `product_id, order_id, run_id, stage, harness, model, route, tokens_in, tokens_out, cost_usd, cost_kind, started_at, finished_at, duration_ms, outcome, commit (product), harness_commit, issue, note`.
- [x] Interim lines (no product commit, `model: none`) stay valid; a reader test parses every line in the repo.

## Comments

**2026-12-18, done:** The records root defaults to the repository root (`HARNESS_RECORDS_DIR` still overrides it). Decision: the three folders Final 3 names, and the ones beside them that a reader follows, sit at the root: `ledger/`, `conversations/`, `deliveries/`, `molds/`, `policies/`, `world/`, `webhooks/`. What a build, a gate and a change leave (`builds/`, `checks/` with each report and the examiner's cases, `changes/` with each change order's time and cost, and `relay/items.jsonl`) is under `runs/`. Everything was moved with `git mv`; folders and files not yet tracked (the Halden runs) were moved with their folders and stay untracked. The release check ignores these folders, so a run writing records never blocks a release.

**The ledger line** now has, in this order: `product_id, order_id, run_id, stage, harness, model, route, tokens, tokens_in, tokens_out, cost_usd, cost_kind, started_at, finished_at, duration_ms, outcome, commit, harness_commit, issue, note`. `commit` is the product repository's commit the line made (null for a stage that made none), `harness_commit` the harness commit that ran it (before, `commit` was the harness's and `product_commit` the product's). `Records.appendLedger` fills every field (null when nothing was recorded) so no writer can leave one out. Stage lines now carry `run_id`; model stages carry the route, the token split and the kind of cost (`Usage.figures()`); a stage's own line adds no cost beside its commit lines.

**Migration:** `node scripts/migrate-ledger.ts [ledger]` brought the 90 existing lines up to the shape (idempotent). Fields the interim harness never recorded stay null: nothing was invented. `tokens` stays the total. The old lines' notes still name `records/molds/...` paths, which were true when written.

**Tests** (`test/ledger.test.ts`): the migration, a reader that parses every line of every file in `ledger/` against the settled shape, and a real order's lines (run, route, split, kind, product commit, no double counting).

**Needs a restart:** the running harness has the old paths in memory.
