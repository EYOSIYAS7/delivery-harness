# 08: Approvals and duplicate deliveries

**What to build:** Refunds or credits above the approval limit wait for a person: the desk requests approval in `#refund-approvals`, notes the ticket and answers `deferred`; the later `approval.decided` completes or hands off the ticket under its governing policy; duplicate events and parallel deliveries for one ticket never act twice. See spec stories 48–52, 54 and ADRs 0002, 0003.

**Blocked by:** 06 (Routine tickets delivered end to end, exactly once)

**Status:** ready-for-agent

- [ ] Above the limit: approval requested with amount and summary and an idempotency key, internal note added, delivery answered `deferred`; no money moves.
- [ ] Approved: refund of the approved amount, reply naming the clauses (e.g. R1, R5, R10 for E2), ticket `solved`.
- [ ] Rejected: hand to a person with a note naming the rejected amount (default; overridden if discovery says otherwise).
- [ ] A duplicate `approval.decided` (same `event_id`) changes nothing and returns the first result.
- [ ] Before any side effect the desk claims the ticket in the shared product store (single transaction, ~90 s lease); a second delivery for the same ticket waits, then returns the stored decision.
- [ ] Approvals are settled under the ticket's governing policy.
- [ ] Seam A tests cover E2 end to end, a rejection, a duplicate event, and two concurrent deliveries for one ticket.
