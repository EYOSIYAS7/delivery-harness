# 02: Ticket decision under policy v1

**What to build:** Given a ticket reading, the order's facts, the customer's recent returns, a governing policy and `virtual_now`, the desk's decision function returns the ticket decision Halden Trail's policy v1 requires: the action (refund, credit offer, exchange offer, replacement, decline, ask the customer, hand to a person), the amount in integer cents, whether approval is needed, the clauses it rests on, and the reply text. Policy is data tagged with when it took effect, so policy v2 later is new data, not new code. See spec stories 33–47 and the Seam B testing decision; ADRs 0003 and 0004.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] E1–E10 from the brief each produce the expected action, amount to the cent and clauses (E9 = $43.43; E4 replacement first with a free label, refund $51.95 when out of stock or declined).
- [ ] Day arithmetic uses delivery day as day 0 and `virtual_now`: day 30 inside, day 31 credit-or-exchange, day 60 inside R2, day 61 no return unless defective; defects covered one year from delivery.
- [ ] Amounts are computed in the agreed order (line value or R12 kit share, R7 15% deduction, R6 cap against amount already refunded, sum, R5 label fee once per return or shipping refund on Halden Trail's error, then any late-credit bonus) with half-up rounding to the cent at each dividing step.
- [ ] R10: an amount above the limit needs approval; exactly $250 does not.
- [ ] R11 triggers (injury or safety, legal threat, open dispute, more than 3 returns in 90 days) hand to a person with no refund decision; the "more than 3" boundary is tested.
- [ ] Gift → store credit only (R8); final sale declined unless defective (R4); missing identifiers → ask the customer only (R9).
- [ ] Replies are plain and short, name the clauses, and sign "Halden Trail Support".
- [ ] Policy is a versioned value with an effective-from time; the function takes the governing policy as input and has no side effects.
- [ ] Table-driven tests at this seam cover every acceptance criterion above.
