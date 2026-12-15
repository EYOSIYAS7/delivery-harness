# 04: New-product order through discovery

**What to build:** When Sim Hours sends a new-product `submit_order`, the harness accepts it at once, then in the background asks the four personas the fixed discovery questions, writes the conversation record and a mold, and records each stage in the ledger, with `order_status` reporting progress. This ticket introduces the world-client adapter (one module for every call to the world, taking world URL and token) and the in-memory fake world used by Seam A. See spec stories 8–18 and 23.

**Blocked by:** 01 (Signed front door answers `describe`)

**Status:** ready-for-agent

- [ ] `submit_order` answers `accepted` with a `product_id` within 10 s; the same `order_id` twice is one order.
- [ ] `order_status` answers within 5 s with state, stage, note and release, and moves through `queued` → `discovering` → … as stages run.
- [ ] Discovery asks Rosa, Tomás, Ivy and Sam the fixed questions from the spec (including R11 counting, the inclusive limit and $150, rejected approvals, whether a label charges the $8, day 45, how offer answers arrive, other delivery kinds), each ≤ 500 characters, all through `ask_person` with the factory token, well under the 60-question cap.
- [ ] Every question and answer is appended to the order's conversation file as it happens.
- [ ] The mold records each rule with the persona answer behind it, marks defaults with their reason, and keeps both versions (persona wins) where a persona contradicts the brief.
- [ ] Each stage run appends one ledger line (product, stage, harness, model, tokens, cost, time, outcome, commit).
- [ ] All world calls go through the world-client adapter; the fake world implements the same interface and records calls.
- [ ] Seam A tests drive this through signed `submit_order` / `order_status` calls against the fake world.
