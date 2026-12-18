# 01: Records at the repository root, and ledger lines that carry every figure

**What to build:** `ledger/`, `conversations/` and `deliveries/` move from `records/` to the harness repository's root (Final 3 names them there), and each ledger line gains the fields `RESULTS.md` will add up: run, issue, product commit, tokens in and out, cost, and cost kind (`billed`, `api_equivalent`, `free`). Old lines are migrated, not rewritten by hand. See spec stories 1–2.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] Records are written under `ledger/`, `conversations/`, `deliveries/` (plus `molds/`, `world/`, `webhooks/`, `policies/` beside them, or under one `records/` folder linked from the root: decide in the issue and say so in `DESIGN.md`).
- [ ] Existing interim and practice records are moved with `git mv` so history stays.
- [ ] A ledger line has: `product_id, order_id, run_id, stage, harness, model, route, tokens_in, tokens_out, cost_usd, cost_kind, started_at, finished_at, duration_ms, outcome, commit (product), harness_commit, issue, note`.
- [ ] Interim lines (no product commit, `model: none`) stay valid; a reader test parses every line in the repo.
