# 0008: The desk reaches the world and the reader through the harness

**Status:** accepted (2026-12-16)

## Context

Ticket 06 makes the reference desk act on `ticket.created` deliveries: read the ticket, decide it
(`decide()`, ADR 0004), and carry the decision out on the live services. The desk runs as a child
process per version (ADR 0001). It needs the live world, which takes the order's **app token**, and a
ticket reader, which may take a model key. Seam A tests use an in-process fake world and must not
call a real model.

## Decision

- The harness runs **desk services** on localhost (`src/desk-services/`): `POST /world/tools`,
  `POST /world/call` (made by the harness with the product's newest order's app token) and `POST /read`.
  Each desk gets the services' URL and a per-start secret in its environment; it holds no world token
  and no model key (`NVIDIA_API_KEY` is removed from its environment).
- Ticket reading is a `TicketReader` (`src/reading/`). With `NVIDIA_API_KEY` set, Nemotron Super (thinking off) on
  NVIDIA's API catalogue reads first (OpenAI-compatible chat, JSON checked against the reading schema,
  12 s timeout) and the keyword reader takes over whenever it fails; without a key, the keyword reader
  alone. `TICKET_READER_MODEL` overrides the model.
- The desk maps each job to whichever tool the world offers (`payments_get_order` or `payments_get`,
  `helpdesk_set_ticket_status` or `helpdesk_set_status`, …) and fills arguments from the tool's schema,
  so the contract page's and Halden Trail's tool names both work. Sim Hours' answer envelope is unwrapped.
- Each live-world call is given up after 15 s. A ticket that names an order the desk cannot read goes
  to a person (not R9's "ask the customer").
- One ticket decision per ticket in the product store (`ticket_decisions`); state-changing calls carry
  `<product>:k1:<action>:<ticket>:<line>` keys, never a request id or webhook id.
- Above the approval limit (R10) the desk calls `teamchat_request_approval` (channel `refund-approvals`,
  then `#refund-approvals` if that is unknown), notes the ticket, stores the decision as a pending approval
  and answers `deferred`. `approval.decided` arrives as a webhook (relay item or `/webhooks/<product>`,
  acknowledged at once and handed to the live version's `POST /event`) or as a delivery; approved carries the
  stored decision out, rejected hands the ticket to a person. Duplicates are settled once, by approval id.
- Before any side effect the desk claims the ticket in the shared product store (`ticket_claims`, 90 s lease).

Practice run 01a27eb1: Nemotron Ultra with thinking timed out (20 s) on every ticket; Super and Lightning
with thinking off answered in under 1 s, so Super with thinking off is the default.

## Consequences

- Tests inject a fake reader and the fake world; no test spends model quota.
- A rate-limited or slow model costs reading quality on that ticket, not the delivery.
- Field names of Halden Trail's tickets and orders are not published; `normaliseTicket` /
  `normaliseOrder` accept the likely variants, and an order that cannot be read goes to a person.
