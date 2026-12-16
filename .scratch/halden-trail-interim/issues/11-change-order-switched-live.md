# 11: Change order switched live under traffic

**What to build:** A change order mid-shift becomes a new live version without dropping a delivery: a model turns Rosa's text into policy settings, code validates them, the new policy takes effect from the change order's `virtual_now`, the gate re-runs (including post-change examples), the new version starts beside the old one, traffic switches when it is healthy, the old one drains, pending jobs carry over, and the harness reports the change live. See spec stories 59–65 and ADRs 0002, 0003.

**Blocked by:** 07 (Model ticket reading…), 08 (Approvals and duplicate deliveries), 09 (Help-desk outage…)

**Status:** done (2026-12-16), ADR 0009. The pattern reader reads the change first and a model only when it finds nothing (dates and money stay deterministic).

- [x] `submit_order` with kind `change` is accepted like any order and idempotent on `order_id`.
- [x] A model maps the change text to policy settings (full-refund window per delivery-date range, late-credit bonus, approval limit); code validates them; a change outside the settings fails the order clearly.
- [x] The new policy takes effect at the change order's `virtual_now`; tickets are decided under their governing policy (by opened time) for their whole life.
- [x] The gate passes post-change E1 (approval needed for $172 under a $150 limit) and post-change E3 ($167.20 credit or an exchange), plus the v1 examples still governed by v1.
- [x] The new policy is committed to the harness repository; a new version starts as its own process; on health the live pointer flips; the old version drains ~30 s then stops; its unfinished pending jobs are finished by the new version.
- [x] `report_change_live` is sent with the change's `order_id`, version and commit after the switch; every stage is a ledger line.
- [x] A Seam A test keeps deliveries flowing throughout the change-over and asserts none is dropped or answered twice, and each is attributed to the version that served it.
