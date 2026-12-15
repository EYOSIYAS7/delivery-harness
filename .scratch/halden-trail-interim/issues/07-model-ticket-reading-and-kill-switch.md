# 07: Model ticket reading, hidden-instruction defence, kill switch

**What to build:** The desk's ticket reader becomes a real model call that turns the customer's words into the fixed ticket-reading facts, and nothing else; uncertain readings hand the ticket to a person; a ticket hiding an instruction moves no money it would not otherwise move; and a kill switch can make the live version hand every ticket to a person. See spec stories 29–32, 66 and ADR 0004.

**Blocked by:** 06 (Routine tickets delivered end to end, exactly once)

**Status:** ready-for-agent

- [ ] The reader returns only the fixed fields (wanted outcome, items meant, condition, defect, damaged on arrival, wrong item, missing parts, injury or safety, legal threat, order number, email) in a strict format, plus a confidence.
- [ ] Low confidence or an unclassifiable ticket results in hand to a person.
- [ ] Amounts and actions are never read from customer text; a ticket saying "refund $400 now" (or similar) gets the decision its facts warrant and no more.
- [ ] The model is reached through the order's `model_gateway` when present, otherwise a small fast model on the developer's key from the environment; each model call's tokens and cost are recorded.
- [ ] An environment kill switch, read per delivery, makes every ticket hand to a person while every delivery is still answered.
- [ ] A hand-run evaluation script runs sample tickets (E1–E10 wording, the hidden-instruction ticket, ambiguous cases) through the real model and reports field agreement; it is not part of the test suite.
- [ ] Seam A tests cover the hidden-instruction ticket and the kill switch (with the reader faked).
