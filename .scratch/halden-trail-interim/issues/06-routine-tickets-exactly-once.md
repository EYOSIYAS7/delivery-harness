# 06: Routine tickets delivered end to end, exactly once

**What to build:** A `ticket.created` delivery reaches the live version, which reads the ticket (through a ticket-reader interface, faked in tests), decides it under the governing policy, acts on the live services with the app token, stores the ticket decision, and answers; the front door records which version served it. Repeats of every kind change nothing. See spec stories 24–28, 46–47, 53, 55, 67.

**Blocked by:** 05 (Gate and first version live)

**Status:** in progress (2026-12-16): desk acts on tickets via desk services (ADR 0008); approvals (R10) wait for ticket 08

- [x] `deliver` answers within the deadline with `request_id`, `status`, `served_by_version`, `summary`; each delivery is routed exactly once to the live version.
- [x] The same `request_id` after completion returns the stored first result; a repeat arriving while the first attempt runs waits for and returns that attempt's result.
- [x] Every delivery is appended to the run's delivery file (request id, served-by version, status, time).
- [ ] The desk carries out every decision kind on the live services: refund, credit/exchange offer with `waiting_on_customer`, replacement with free label, decline, ask the customer, hand to a person (note + `with_person`), each with a reply where the decision has one.
- [x] Every state-changing world call carries a key built from product, key version, action, ticket and line; never from `request_id` or `webhook-id`.
- [x] One ticket decision is stored per ticket; the same ticket re-sent under a new `request_id` returns it with no new world calls and no new reply.
- [x] Only the app token is used against live services.
- [x] Seam A tests run E1–E10-shaped tickets through signed `deliver` calls and assert the fake world's end state and call counts.
