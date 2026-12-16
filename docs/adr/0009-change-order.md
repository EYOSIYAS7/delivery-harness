# 0009: A change order is a new policy, gated and switched in under traffic

**Status:** accepted (2026-12-16)

## Context

Ticket 11: partway through the shift Sim Hours sends a `submit_order` of kind `change` (Rosa's holiday
policy). ADR 0003 makes a policy data tagged with the virtual time it took effect; the decision code does
not change. The new version must go live without dropping or doubling a delivery, and the harness must
call `report_change_live`.

## Decision

- **Reading.** A pattern reader turns the change text into the settings a change may move: full-refund
  windows per delivery-date range, the default window, the late-credit bonus and the approval limit. It is
  deterministic on dates and money, so it goes first; with `NVIDIA_API_KEY` set, Nemotron is asked only when
  the patterns find nothing, and a change it says the settings cannot express fails the order. Code then
  checks every setting's range (`invalidChange`). Nothing readable or nothing valid: the order fails and the
  live version is untouched.
- **Policy.** The change is applied on top of the live version's latest policy, in force from the change
  order's `virtual_now`, and the whole list is written to `records/policies/<product>/<version>.json`
  (committed with the run's records). A version starts with `--policies <file>`; a version without a file
  runs policy v1. Each ticket is decided under the policy in force when it was opened, so a ticket opened
  before the change keeps the old rules even when the new version serves it, approvals included.
- **Stages** (each a ledger line): `change-policy`, `build` (source check), `test-decisions` (v1 and
  post-change E1/E3 examples), `deploy-health` (version 1.N.0 starts beside the live one), `deploy-switch`
  (flip the live pointer, `report_change_live` with the change's `order_id`, version and commit; the old
  version keeps running 30 s for deliveries already routed to it, then stops). Pending approvals live in
  the shared product store, so the new version settles the old one's.
- If `report_change_live` fails after the switch, the new version stays live (switching back under traffic
  is worse) and the order's note says the report failed.

## Consequences

- Wording the patterns do not cover depends on the model; the change order fails rather than guesses.
- Seam A test `test/change-order.test.ts` keeps deliveries flowing through the switch and checks none is
  dropped or doubled, the report, both governing policies, the policy record and the drain.
