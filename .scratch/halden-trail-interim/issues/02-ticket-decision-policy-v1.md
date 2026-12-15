# 02: Ticket decision under policy v1

**What to build:** Given a ticket reading, the order's facts, the customer's recent returns, a governing policy and `virtual_now`, the desk's decision function returns the ticket decision Halden Trail's policy v1 requires: the action (refund, credit offer, exchange offer, replacement, decline, ask the customer, hand to a person), the amount in integer cents, whether approval is needed, the clauses it rests on, and the reply text. Policy is data tagged with when it took effect, so policy v2 later is new data, not new code. See spec stories 33–47 and the Seam B testing decision; ADRs 0003 and 0004.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] E1–E10 from the brief each produce the expected action, amount to the cent and clauses (E9 = $43.43; E4 replacement first with a free label, refund $51.95 when out of stock or declined).
- [x] Day arithmetic uses delivery day as day 0 and `virtual_now`: day 30 inside, day 31 credit-or-exchange, day 60 inside R2, day 61 no return unless defective; defects covered one year from delivery.
- [x] Amounts are computed in the agreed order (line value or R12 kit share, R7 15% deduction, R6 cap against amount already refunded, sum, R5 label fee once per return or shipping refund on Halden Trail's error, then any late-credit bonus) with half-up rounding to the cent at each dividing step.
- [x] R10: an amount above the limit needs approval; exactly $250 does not.
- [x] R11 triggers (injury or safety, legal threat, open dispute, more than 3 returns in 90 days) hand to a person with no refund decision; the "more than 3" boundary is tested.
- [x] Gift → store credit only (R8); final sale declined unless defective (R4); missing identifiers → ask the customer only (R9).
- [x] Replies are plain and short, name the clauses, and sign "Halden Trail Support".
- [x] Policy is a versioned value with an effective-from time; the function takes the governing policy as input and has no side effects.
- [x] Table-driven tests at this seam cover every acceptance criterion above.

## Comments

**2026-12-15, implemented.** `decide()` in `src/reference-desk/decide.ts` (pure), policy as data with `governingPolicy()` in `policy.ts`, replies in `reply.ts`. Seam B tests in `test/reference-desk/` (E1–E10, post-change E1/E3 with the change order written as v2 data, all edges in the checklist).

Defaults taken where the brief is silent (discovery answers may override; each is one place in `decide.ts` or `policy.ts`):
- Day counting uses calendar days in `America/Denver` (policy data). Ask Sam how `virtual_now` and delivery dates are zoned.
- "More than 3 returns in 90 days" does not count the current ticket (input `returnsInLast90Days`). Ask Rosa.
- Wrong item: replacement first, full refund (+ shipping) if out of stock or declined, free label (R5); held to the day-60 limit, not to final sale. Ask Ivy.
- Approval (R10) is flagged on any refund, credit or credit offer above the limit, so post-change E3's $167.20 offer is marked as needing approval when taken up. Ask Tomás.
- A ticket mixing final-sale and returnable lines, an unsure reading, unknown condition, or items that can't be matched go to a person (story 31). A line already fully refunded is declined under R6.
- Label fee: deducted from the refund/credit ($8 once per return), as in E1; Sam/Tomás may say issuing the label charges it instead.
