# Delivery Harness

The system that takes a client's request for an app from Sim Hours, finds out what the client's people know, gets the app built and checked, runs it, and serves its live traffic, including changes while it is live.

## Parties

**Client**:
The business that orders an app through Sim Hours (Halden Trail on Wednesday, an unknown client on Friday).
_Avoid_: Customer (that word is reserved for the client's own customers)

**Persona**:
One of the client's people the harness may question, named by a `persona_id` (e.g. `rosa`, `tomas`).
_Avoid_: Stakeholder, user

**Customer**:
A person who writes to the client's help desk; the author of a ticket.
_Avoid_: User, client

## Orders and products

**Order**:
One request from Sim Hours to the harness, identified by `order_id`; either a new-product order or a change order.
_Avoid_: Job, task, request

**Change order**:
An order that alters a product already live, arriving while it serves traffic.
_Avoid_: Update, patch

**Product**:
The app one client ordered, identified by `product_id`; it lives across many versions.
_Avoid_: Service, project

**Version**:
One built, runnable release of a product, named by a version string and a commit.
_Avoid_: Build, deployment, revision

**Live version**:
The one version of a product that new deliveries are routed to at a given moment.
_Avoid_: Current, active, prod

**Mold**:
The versioned description a product is built from: what it does, its rules, the services it uses, decisions taken and why, defaults marked as defaults, and how success is measured.
_Avoid_: Spec, requirements

**Reference desk**:
The hand-written Halden Trail refund app used for the interim run; scaffolding inside the harness, never presented as a product repository.
_Avoid_: Halden Trail product, the app

**Policy settings**:
The fixed set of values a change order may alter in a policy (refund window per delivery-date range, late-credit bonus, approval limit); a change outside them fails the order rather than being guessed.
_Avoid_: Parameters, config

## Building and releasing

**Stage**:
One step an order goes through in the harness (discover, build, test, deploy, switch), each run recorded once in the ledger.
_Avoid_: Step, phase, job

**Ledger**:
The append-only record of every stage run: product, stage, harness, model, tokens, cost, time, outcome, commit.
_Avoid_: Log, audit trail

**Gate**:
The checks a version must pass before it may be marked complete or switched to.
_Avoid_: CI, test run

**Release record**:
What the harness sends Sim Hours in `mark_build_complete` when a version goes live: product, version (`1.0.0`, then `1.1.0`, …), repository, commit, the app's webhook URL and health endpoint, notes. `order_status` names only the version.
_Avoid_: Release notes, deployment record

**Kill switch**:
A flag that makes the live version hand every ticket to a person, so no money moves while deliveries are still answered.

## Traffic

**Front door**:
The harness's MCP server that Sim Hours calls: `describe`, `submit_order`, `order_status`, `deliver`.
_Avoid_: API, gateway, endpoint

**Delivery**:
One call to `deliver`, identified by `request_id`, carrying a kind (`ticket.created`, `schedule.<name>`), a `virtual_now` and a payload; answered `handled`, `deferred` or `rejected`. Approval decisions and refund settlements are not deliveries: they are webhooks.
_Avoid_: Request, event, message

**Webhook**:
An event the world sends to the app's webhook URL (`approval.decided`, `refund.settled`), signed with the run's `webhook_secret` (not the registration secret); it can arrive twice or out of order, so it is deduplicated on `webhook-id` and on the event's own id.
_Avoid_: Callback, notification

**Served-by version**:
The version a delivery was routed to and answered by.

**Switch**:
Making a newly healthy version the live version while the old one finishes what it holds.
_Avoid_: Deploy, cutover, swap

## Decisions

**Policy**:
The client's rules for a product, in numbered clauses (R1–R12), versioned and tagged with when each version took effect.
_Avoid_: Rules engine, config

**Governing policy**:
The policy version in force when a ticket was opened; it decides that ticket to the end, approvals included.

**Ticket reading**:
The structured facts a model extracts from a customer's words (what they want, which items, condition, defect, missing parts, safety or legal flags, identifiers); never an amount or an action.
_Avoid_: Intent, classification, parse

**Ticket decision**:
The one outcome the desk reaches for a ticket (refund, credit, exchange, replacement, decline, ask the customer, or hand to a person) with its amount and the clauses it rests on; stored once and repeated, never re-made.
_Avoid_: Result, verdict

**Hand to a person**:
Setting a ticket `with_person` with an internal note saying why, and taking no money action.
_Avoid_: Escalate, route to human

**Follow-up**:
A later customer message on a ticket already decided, which may complete an offer (credit accepted, exchange chosen, replacement declined); unlike a repeat, it can produce a new ticket decision.
_Avoid_: Reply, update

## The world

**World**:
The simulated company Sim Hours runs for one scenario: its people, its services and its virtual clock.

**Practice services**:
The world's copy of the client's systems that the harness builds and tests against, reached with the factory token.
_Avoid_: Sandbox, staging

**Live services**:
The world's copy of the client's systems that the live version acts on, reached with the app token; their end state is what gets scored.
_Avoid_: Production

**Virtual time**:
The world's clock, given as `virtual_now`; every date rule uses it.
_Avoid_: Now, wall-clock time
