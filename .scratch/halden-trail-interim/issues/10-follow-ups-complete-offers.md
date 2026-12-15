# 10: Follow-ups complete offers

**What to build:** A later customer message on a ticket waiting on the customer completes the open offer: credit accepted, exchange chosen, or replacement declined (then refund). Anything else in a follow-up hands the ticket to a person; a plain repeat still returns the stored decision. See spec story 56 and the follow-up glossary entry.

**Blocked by:** 06 (Routine tickets delivered end to end, exactly once)

**Status:** ready-for-agent

- [ ] A follow-up re-reads the ticket thread and recognises which open offer it answers.
- [ ] Credit accepted → credit issued for the offered amount; exchange chosen → exchange; replacement declined → refund (E4: $51.95); each with a reply and the right status.
- [ ] A follow-up that answers no open offer hands the ticket to a person.
- [ ] A plain repeat of the original ticket still returns the stored decision with no new world calls.
- [ ] If discovery (Sam) shows offer answers arrive another way, the recognised delivery shape follows Sam's answer.
- [ ] Seam A tests cover E3 and E4 follow-ups and an unrelated follow-up.
