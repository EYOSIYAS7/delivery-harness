# 08: The examiner, checks the builder cannot read, and the gate

**What to build:** The examiner (route `examiner`, different from the builder's) turns each mold rule into check cases: fixtures in the real tool shapes, expected writes, forbidden writes, expected delivery status, and the rule it covers. Fixed contract checks cover a repeated `request_id`, a duplicate webhook, approval before money, money never above remaining, minor units, a merged ticket, a hidden instruction in customer text, a temporary service failure, and the scheduled job. Checks are stored in `workdir/checks/<product>/<version>/`, outside the product repository. The gate starts the built app against a fake world that answers from each case and records every write; money checks run twice; planted bugs are applied to a copy of the app and the catches recorded. See spec stories 31–38.

**Blocked by:** 02 (Model routes), 03 (Fake Larkspur world), 06 (App runtime)

**Status:** ready-for-agent

- [ ] Case format validated by code; a case naming no rule is rejected; `coverage.md` lists every mold rule with its checks (a rule with none fails the gate unless marked untestable with a reason).
- [ ] Planted bugs from code, no model: flip a comparison, shift an amount by one minor unit, drop an idempotency key, skip the approval call. `checks-report.json` records each bug and which checks caught it; a ledger line per gate run.
- [ ] A failing gate gives the builder the failing checks' names and rules only, for at most two repair rounds, then fails the order.
- [ ] Practice smoke test against the real practice copy (factory token), then `practice_reset`.
- [ ] Seam C test: a fixed small app plus planted bugs; asserts the expected catches.
- [ ] For Halden Trail, the reference desk serves as the oracle: generated cases are run against it and disagreements recorded (used by 11).

## Comments

**2026-12-18, part 08a done:** `src/examiner/`: `check-case.ts` (the case format, validated with zod; a case must name its rule and expect something; `money` is set when it expects or forbids a refund or credit), `case-world.ts` (answers reads from the case's fixtures, `not_found` otherwise; records each write once per idempotency key; checks arguments against the tool schema; plays errors such as `503` or `exceeds_remaining` a set number of times), `judge.ts` (pass/fail with plain-words failures, which are all the builder will ever see), `check-services.ts` (the desk-services interface backed by a case world). 13 tests, including the example product passing a case end to end. Next for 08b: the examiner writing cases from the mold, fixed contract checks, running the app process per case, money cases twice, planted bugs, the gate.
