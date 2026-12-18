# 10: Change order on a built product

**What to build:** A change order updates the mold (v2; a follow-up question to the person who sent it if the text leaves something open, logged like discovery), the examiner updates the checks, Claude Code (route `change_edit`, Haiku on OpenRouter first) edits the product on a new commit naming a new issue and the run, the gate re-runs, the new version starts beside the old one and takes traffic on health, the old one drains, and `report_change_live` goes out with the product commit. Tickets opened before the change keep the rule in force when they were opened (ADR 0003). See spec stories 42–43.

**Blocked by:** 09 (Deploy a built version)

**Status:** ready-for-agent

- [ ] Each step a ledger line; the change's total time and cost add up from them (for `RESULTS.md`, per accepted change).
- [ ] A change the harness cannot express fails safely: the live version is untouched, the order ends `failed` with a note.
- [ ] Seam A test: deliveries keep flowing through the change; none missed or answered twice.
- [ ] Time from change order to `report_change_live` recorded; target: under 10 real minutes.
