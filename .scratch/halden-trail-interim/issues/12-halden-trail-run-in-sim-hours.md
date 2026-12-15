# 12: Halden Trail run in Sim Hours

**What to build:** The harness plays the real Halden Trail scenario from order to close and the developer marks the run to submit. The world client is pointed at the real world (reading service schemas from `tools/list`), the contract-check scenario passes first, then up to three Halden Trail runs, with records committed. See spec Problem Statement and Further Notes.

**Blocked by:** 03 (Register the harness in Sim Hours), 10 (Follow-ups complete offers), 11 (Change order switched live under traffic)

**Status:** ready-for-human

- [ ] If Sim Hours has published the full Factory contract (world fields `webhook_secret`, `inbound_url`, `inbound_secret`; app webhooks and health checks), it has been absorbed in the world client and front door first (open a separate ticket for it when it lands).
- [ ] The world client works against the real world: `view`, `ask_person`, practice and live services, using schemas from `tools/list`.
- [ ] The contract-check scenario passes (every tool, a repeated delivery and event, a change order).
- [ ] A Halden Trail run reaches the shift, answers nearly every delivery in time, completes approvals, reports the change live, and closes.
- [ ] After each run, the ledger, delivery and conversation files are committed to the harness repository; the run to submit is marked in Sim Hours before Wednesday 2026-12-16 20:00 UTC.
- [ ] The developer can follow one delivery from Sim Hours through the front door to the world and back, and explain what happened on the change order.
