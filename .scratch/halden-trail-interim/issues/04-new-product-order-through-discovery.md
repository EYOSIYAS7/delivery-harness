# 04: New-product order through discovery

**What to build:** When Sim Hours sends a new-product `submit_order`, the harness accepts it at once, then in the background asks the four personas the fixed discovery questions, writes the conversation record and a mold, and records each stage in the ledger, with `order_status` reporting progress. This ticket introduces the world-client adapter (one module for every call to the world, taking world URL and token) and the in-memory fake world used by Seam A. See spec stories 8–18 and 23.

**Blocked by:** 01 (Signed front door answers `describe`)

**Status:** done

- [x] `submit_order` answers `accepted` with a `product_id` within 10 s; the same `order_id` twice is one order.
- [x] `order_status` answers within 5 s with state, stage, note and release, and moves through `queued` → `discovering` → … as stages run.
- [x] Discovery asks Rosa, Tomás, Ivy and Sam the fixed questions from the spec (including R11 counting, the inclusive limit and $150, rejected approvals, whether a label charges the $8, day 45, how offer answers arrive, other delivery kinds), each ≤ 500 characters, all through `ask_person` with the factory token, well under the 60-question cap.
- [x] Every question and answer is appended to the order's conversation file as it happens.
- [x] The mold records each rule with the persona answer behind it, marks defaults with their reason, and keeps both versions (persona wins) where a persona contradicts the brief.
- [x] Each stage run appends one ledger line (product, stage, harness, model, tokens, cost, time, outcome, commit).
- [x] All world calls go through the world-client adapter; the fake world implements the same interface and records calls.
- [x] Seam A tests drive this through signed `submit_order` / `order_status` calls against the fake world.

## Comments

**2026-12-15, implemented.** World client `src/world/world-client.ts` (interface + real MCP client; fake in `test/fake-world.ts`), orders `src/orders/` (store, background pipeline with a ledger line per stage run, `stages.ts`), discovery `src/discovery/` (questions and mold entries as data in `halden-trail.ts`, `discover-stage.ts`, `mold.ts`), records `src/records.ts`, front-door tools in `src/mcp-server.ts`. Tests: `test/orders.test.ts` (Seam A).

Assumptions and defaults to confirm:
- **World auth:** the real world client sends the token as `Authorization: Bearer <token>`; `ask_person`'s answer is read from an `answer` field, else the text. Neither is published yet. The real client has no test of its own (only the fake is exercised); the contract-check scenario is its first real test.
- **Order end state until 05/11:** a new-product order runs discover and then ends `failed` with a note saying no stage releases it yet; a change order is accepted and fails the same way. 05 adds build/test/deploy (the deploy stage returns the release, which makes the order `live`).
- **product_id:** client-name slug + 8 hex of sha256(`order_id`), so a repeated order gets the same id.
- **World tokens** are kept in the orders table of the harness store (`workdir/`, gitignored) so a restart can resume; they never reach logs, `order_status` or records.
- **Records** go to `records/` (`HARNESS_RECORDS_DIR`): `ledger/<product_id>.jsonl`, `conversations/<order_id>.jsonl`, `molds/<product_id>/v1.md`. Ids are escaped into one safe path segment.
- **Discovery:** 23 questions (spec said about 16; the extra ones carry the handoff's decision defaults and the open questions). A failed question is asked once more after 500 ms, so at most 46 of the 60 allowed questions. Discovery resumes after a restart without asking answered questions again.
- **Mold reading is deterministic, not a model:** a persona contradicts the brief when the answer states a $ amount, day count or percentage the brief doesn't (persona wins, both kept). Open decisions are settled by phrase patterns, and an answer that matches none leaves the default marked "to confirm". Limits: a contradiction stated without a number is not caught, and an unrelated number can show as a contradiction. Reading answers with a model can come with ticket 07's model access. The mold is a record; the desk's policy is still code (`POLICY_V1`).
- **Ledger cost** stays `cost_usd` as a decimal; model costs are fractions of a cent, and the integer-cents rule is for customer money.
- **Commit** in the ledger comes from `git rev-parse HEAD` (or `HARNESS_COMMIT`), falling back to `unknown`; 05 should refuse to release on `unknown` or a dirty tree.
