# 03: A fake Larkspur Pantry world for the tests

**What to build:** A fake world for Seam A tests built from `../briefs/larkspur-world.md`: `view` (brief, the four people), `ask_person` (scripted answers), both tool lists with the six services (helpdesk, orders with subscriptions, payments in minor units, team chat with approvals, policy pages, kitchen cutoffs and packing report), idempotency on every write, `exceeds_remaining`, merged tickets refusing replies, local-time `delivered_at` with `tz`, and the two webhooks (`approval.decided`, `refund.settled`). It can also run a short shift: tickets, a duplicate, a `schedule.packing_report`, a change order. See spec story 44.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] The fake answers every tool on the World Viewer page with plausible shapes; the shapes are replaced by the real ones once the scouting run (12) saves them.
- [ ] Writes are recorded so tests can assert end state (refunds, credits, replies, statuses, merges, subscription changes, report filed).
- [ ] An option for tool names `subscription_*` vs `orders_subscription_*`, to prove names come from `tools/list`.
- [ ] A test drives one order through the existing front door against it.
