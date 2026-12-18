# 03: A fake Larkspur Pantry world for the tests

**What to build:** A fake world for Seam A tests built from `../briefs/larkspur-world.md`: `view` (brief, the four people), `ask_person` (scripted answers), both tool lists with the six services (helpdesk, orders with subscriptions, payments in minor units, team chat with approvals, policy pages, kitchen cutoffs and packing report), idempotency on every write, `exceeds_remaining`, merged tickets refusing replies, local-time `delivered_at` with `tz`, and the two webhooks (`approval.decided`, `refund.settled`). It can also run a short shift: tickets, a duplicate, a `schedule.packing_report`, a change order. See spec story 44.

**Blocked by:** none

**Status:** done (this commit). `test/fake-larkspur-world.ts` and `test/larkspur-world.test.ts`.

- [x] The fake answers every tool on the World Viewer page with plausible shapes; the shapes are replaced by the real ones once the scouting run (12) saves them.
- [x] Writes are recorded so tests can assert end state (refunds, credits, replies, statuses, merges, subscription changes, report filed).
- [x] An option for tool names `subscription_*` vs `orders_subscription_*`, to prove names come from `tools/list`.
- [x] A test drives one order through the existing front door against it.

## Notes

- The fake is standalone (`createLarkspurWorld`), not built on the 08a `CaseWorld`: it keeps two copies of the data (practice for the factory token, live for the app token), answers in Sim Hours' envelope, and `releaseEvents()` hands back the `approval.decided` and `refund.settled` webhooks for the live copy.
- Shapes are guesses from `larkspur-world.md`; swap them for the saved ones after the scouting run (12).
- **Finding for 04/07/12:** the gate's practice smoke test (`src/gate/gate-stages.ts`, `SMOKE_CHANNEL = "refund-approvals"`) posts to a Halden Trail channel. Against Larkspur it gets `channel_unknown`; it still passes only because the world marks the repeat `replayed`. It should take its channel from `view` or the mold.
- The order test runs the existing pipeline (Halden's scripted questions, the reference desk). Only `tomas` exists in both casts, so only the 7 of 24 Halden questions put to `tomas` get answers; that is what 04 replaces.
