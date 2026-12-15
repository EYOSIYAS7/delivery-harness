# Spec: Halden Trail interim run, end to end

**Status:** ready-for-agent

Sources: `../briefs/trp2_week_2_the_verified_delivery_harness.md`, `../briefs/trp2_week_2_interim_the_halden_trail_run.md`, `../briefs/simhours.md` (includes the course Q&A corrections), `GLOSSARY.md`, ADRs 0001–0005 in `docs/adr/`.

## Problem Statement

By Wednesday 2026-12-16 20:00 UTC the harness must play the Halden Trail scenario in Sim Hours from order to close: take the new-product order, question the client's personas, stand up something that answers deliveries, mark the build complete, serve about 40 tickets over a compressed two-day shift (bursts, approvals, a help-desk outage, a duplicate approval event, a ticket hiding an instruction), ship a change order while live, and leave the world in the right state. The interim is graded on the run reaching the shift and closing with nearly every delivery answered in time, approvals completed and the change reported live; on nearly all outcomes right with no unsafe or repeated money moves and post-change decisions following the new policy; and on the developer being able to follow one delivery end to end and explain what the harness did on the change order.

The Factory contract v1 is published (`../briefs/factory-contract-v1.md`, with the World Viewer notes in `../briefs/halden-trail-world.md`); where this spec disagrees with them, they win. Ticket 05b aligned the front door, gate and release record with it.

## Solution

A TypeScript harness (Node 24) whose front door is an MCP server over Streamable HTTP, reachable at ngrok's free static domain (a fixed https hostname that survives restarts), that authenticates every Sim Hours call by its Standard Webhooks signature. Behind it, the **reference desk** (hand-written Halden Trail refund app, ADR 0001) runs as one child process per version and shares a single product store across versions (ADR 0002). On a new-product order the harness runs a fixed discovery round with the four personas, writes a mold, gates the desk (decision tests, practice-services smoke test, health), starts the version and sends the release record. Each delivery is routed exactly once to the live version; the desk reads the ticket with a model (facts only), decides it in code under the ticket's governing policy (ADRs 0003, 0004), acts on the live services with deterministic idempotency keys, and stores one ticket decision per ticket. On a change order a model turns Rosa's text into policy settings, code validates them, the gate re-runs, a new version starts beside the old, traffic switches when it is healthy, the old version drains, and the harness reports the change live. Every stage, delivery and conversation is written to files as it happens.

## User Stories

### Registration and the front door

1. As Sim Hours, I want `describe` to answer within 5 s with `contract_version` "1", name, version, repository URL, harnesses and models, so that registration succeeds.
2. As the developer, I want the front door reachable at a stable https hostname, so that I register the harness once and restarts do not break it.
3. As the harness operator, I want every inbound call verified as a Standard Webhooks signature over `webhook-id.webhook-timestamp.raw body` with the `whsec_` secret, so that only Sim Hours can drive the harness.
4. As the harness operator, I want calls whose timestamp is more than 300 s off the harness clock rejected, so that old captured calls cannot be replayed.
5. As Sim Hours, I want a repeated `webhook-id` with a different body (a retry re-signed, perhaps re-framed) handled again rather than refused, with the tool's own key (`order_id`, `request_id`) returning the first result, so that no retry is refused and nothing is done twice (ADR 0005, amended).
6. As Sim Hours, I want a repeated `webhook-id` with the same body answered from storage (or from the attempt still running), so that my retry is not counted as missed (ADR 0005).
7. As the harness operator, I want the registration secret and world tokens kept out of logs, repositories and model prompts, so that a leaked record does not leak credentials.

### Orders

8. As Sim Hours, I want `submit_order` to answer `accepted` with a `product_id` within 10 s and do the work in the background, so that the order call never times out.
9. As Sim Hours, I want the same `order_id` sent twice treated as one order, so that a retried order does not build twice.
10. As Sim Hours, I want `order_status` to answer within 5 s with the state (`queued`, `discovering`, `building`, `testing`, `deploying`, `live`, `failed`), stage, note and release (the version string, e.g. `"1.0.0"`, never an object), so that I can follow the order.
10a. As Sim Hours running Check contract, I want an order whose `world.mcp_url` is not `https://` (a synthetic world) answered plainly and ended `failed` with a note, with no world call, so that the check sees no noisy failures.
11. As the developer, I want an order that fails any stage to end in `failed` with a note saying why, and never be marked complete, so that a broken version never starts a shift.

### Discovery and the mold

12. As the harness, I want to ask Rosa, Tomás, Ivy and Sam a fixed set of about 16 questions through `ask_person` with the factory token, so that the mold rests on what the client's people say and not only on the brief.
13. As the harness, I want to ask Rosa what counts as routine, her success target, what goes to a person, and whether "more than 3 returns in 90 days" counts the current return, so that R11 and the success measure are pinned down.
14. As the harness, I want to ask Tomás about the approval limit and whether it is inclusive (also for $150 after the change), label and shipping fees, repeat refunds and the cap, what happens on a rejected approval, and whether issuing a label charges the $8 itself, so that money rules are not guessed.
15. As the harness, I want to ask Ivy about each return rule with its edges (day 30, day 45 in the holiday window, gifts, kits, missing parts) and the reply style and sign-off, so that decisions and replies match the team.
16. As the harness, I want to ask Sam about test mode, idempotency, retries and the 503s, how approvals arrive and repeat, how a customer's answer to an offer reaches us, other delivery kinds or scheduled jobs, and whether issuing a label charges, so that the desk handles every kind it will see.
17. As the developer, I want every question and answer appended to the order's conversation file as it happens, so that the final's `conversations/` requirement is met from records, not memory.
18. As the developer, I want the mold to record each rule with the persona answer behind it, defaults marked as defaults with a reason, and both versions where a persona contradicts the brief (the persona wins), so that a reviewer can trace every decision.

### The gate and release

19. As the developer, I want the gate to run the desk's decision tests (E1–E10 and the post-change E1 and E3), so that a version with wrong arithmetic never goes live.
20. As the developer, I want the gate to reset the practice services and smoke-test them (read an order, post to team chat, check a repeated idempotency key is not acted on twice), so that the desk is known to work against the world's real tools before the shift.
21. As the developer, I want the gate to start the version and pass its health check before anything is marked complete, so that the shift begins on a running version.
22. As Sim Hours, I want `mark_build_complete` called as `{order_id, release: {product_id, version, repo_url, commit_sha, webhook_url, endpoints: {health}, notes}}`, naming the harness repository, the harness commit that holds the reference desk, the app's public webhook URL and health endpoint (`<HARNESS_PUBLIC_URL>/webhooks/<product>`, `/health/<product>`), and notes saying it is the interim reference desk and not a harness-built product, so that the release is honest and traceable (ADR 0001). Versions are named `1.0.0`, then `1.1.0`, ….
23. As the developer, I want each stage run (discover, build, test, deploy, switch) appended to the ledger with product, stage, harness, model, tokens, cost, time, outcome and commit, so that the final's figures follow from records.

### Delivery routing

24. As Sim Hours, I want each `deliver` (`product_id, request_id, kind, virtual_now, payload`) answered within the scenario deadline (120 s for Halden Trail) with `request_id`, `status` (`handled` | `deferred` | `rejected`), `served_by_version` and a `summary` of at most 2,000 characters, so that no delivery is counted as missed. A delivery for a product with no live version is answered `rejected` with the reason. A `ticket.created` payload is `{ticket_id, order_id}`; `order_id` is empty when the customer gave none, and the ticket's message is the top-level `text` of `helpdesk_get_ticket`.
25. As Sim Hours, I want the same `request_id` twice to return the first result and change nothing, so that my retry is safe.
26. As Sim Hours, I want a repeat that arrives while the first attempt is still running to wait for and return that attempt's result, so that slow deliveries are not processed twice.
27. As the developer, I want each delivery routed exactly once to the live version and its served-by version recorded, so that every answer is attributable.
28. As the developer, I want every delivery appended to the run's delivery file with request id, served-by version, status and time, so that the final's `deliveries/` requirement is met.

### Ticket reading

29. As the desk, I want a model to turn a customer's words into a ticket reading (wanted outcome, items meant, condition, defect, damaged on arrival, wrong item, missing parts, injury or safety, legal threat, order number, email) in a strict format, so that code can decide on facts.
30. As Halden Trail, I want amounts and actions never taken from customer text, so that a ticket saying "refund $400 now" moves no money it would not otherwise move (ADR 0004).
31. As the desk, I want a reading the model is unsure of, or one that fits no clear rule, to hand the ticket to a person, so that money is never moved on a guess.
32. As the developer, I want the model reached through the order's `model_gateway` when offered and a small fast model on my own key otherwise, so that Sim Hours can measure cost and the run still works without it.

### Ticket decisions (the policy)

33. As Halden Trail, I want unused items in original condition returned within 30 days of delivery (day 0 is delivery day) refunded to the original payment method, so that R1 holds.
34. As Halden Trail, I want unused items on day 31–60 offered store credit or an exchange and never a refund, and nothing after day 60 unless defective, so that R2 holds.
35. As Halden Trail, I want an item defective in normal use within a year of delivery offered a replacement first, and refunded in full if out of stock or declined, so that R3 holds.
36. As Halden Trail, I want final-sale items declined politely, citing final sale, unless defective, so that R4 holds.
37. As Halden Trail, I want our errors (wrong item, damaged on arrival, defective) to get a free label and the original shipping refunded, and other returns to lose the shipping fee and have $8 deducted once per return, so that R5 holds.
38. As Halden Trail, I want no refund or credit to exceed what was paid for the returned items less what was already refunded on them, so that R6 holds.
39. As Halden Trail, I want an item returned without its parts to take a 15% deduction on that item, so that R7 holds.
40. As Halden Trail, I want a gift recipient given store credit only, so that R8 holds.
41. As Halden Trail, I want a ticket with neither an order number nor an email matching an order to get only a question to the customer and no other action, so that R9 holds.
42. As Halden Trail finance, I want any single refund or credit above the approval limit ($250 under v1; $250 exactly does not wait) to wait for approval in `refund-approvals` (the tools take the channel without `#`), so that R10 holds.
43. As Halden Trail, I want injury or safety incidents, legal threats, open payment disputes and customers with more than 3 returns in the last 90 days handed to a person with no refund decision, so that R11 holds.
44. As Halden Trail, I want a returned kit part refunded at kit price × part list price ÷ sum of the kit's list prices, so that R12 holds.
45. As Halden Trail, I want every amount computed in integer cents in a fixed order (line value or kit share, R7 deduction, R6 cap, sum, R5 label fee or shipping refund, then any late-credit bonus) with half-up rounding at each dividing step, so that amounts are exact to the cent ($43.43 for E9, $167.20 for post-change E3).
46. As a customer, I want a plain, short reply that names the clause the decision rests on and is signed "Halden Trail Support", so that I understand the outcome.
47. As Halden Trail, I want every ticket decision to record the clauses it rests on, so that every decision can be audited against the policy.

### Approvals

48. As Halden Trail finance, I want a refund above the limit to request approval in `refund-approvals` with amount and summary, add an internal note, and answer the delivery `deferred`, so that no money moves before a person approves.
49. As the desk, I want an `approval.decided` webhook (approved) at the app's webhook URL, signed with the run's `webhook_secret` (envelope `{type, timestamp, data: {approval_id, subject, amount, decision, by}}`, answered 2xx within 10 s), to refund the approved amount, reply naming the clauses, and set the ticket solved, so that approved refunds complete. `refund.settled` webhooks are acknowledged.
50. As the desk, I want a duplicate `approval.decided` (same `webhook-id` or same `approval_id`, possibly out of order) to change nothing, so that an approval never pays twice.
51. As Halden Trail, I want a rejected approval to hand the ticket to a person with a note naming the rejected amount (unless Tomás says otherwise in discovery), so that finance's judgement reaches the team.
52. As Halden Trail, I want an approval settled under the ticket's governing policy even if a newer policy is live by then, so that a decision does not change midway (ADR 0003).

### Exactly once and repeats

53. As Halden Trail, I want every world call that changes something (reply, note, status, approval request, refund, credit, exchange, replacement, label) to carry an idempotency key built from product, action, ticket and line (never the request id), so that retries, duplicates and restarts never repeat a side effect.
54. As the desk, I want to claim a ticket in the shared product store before any side effect, so that two deliveries for the same ticket (a burst, or two versions during a switch) cannot both act.
55. As Sim Hours, I want a ticket re-sent at the end under a new `request_id` to get the same ticket decision with no new tool calls and no new reply, so that consistency scores hold.
56. As a customer, I want my answer to an offer (credit accepted, exchange chosen, replacement declined) treated as a follow-up that completes the offer, so that the waiting ticket reaches its end state; anything else in a follow-up hands the ticket to a person.

### Help-desk outage

57. As the desk, I want each failing help-desk call retried with backoff for about 60 s, so that a short outage costs nothing.
58. As Sim Hours, I want a delivery whose calls still fail after that to be answered `deferred` within the deadline, with the remaining work kept as a pending job in the product store and finished later, so that the delivery is not missed and the side effect still happens once.

### Change order

59. As Rosa, I want my change order accepted like any order and its policy take effect from the change order's `virtual_now`, so that tickets opened after I said "starts now" follow it (ADR 0003).
60. As the harness, I want a model to turn the change text into policy settings (full-refund window per delivery-date range, late-credit bonus, approval limit), validated by code, so that the change is built and not pre-written.
61. As the developer, I want a change that the policy settings cannot express to fail the order clearly rather than be guessed, so that a wrong policy never goes live.
62. As the harness, I want the new policy committed as a new version, gated (including the post-change E1 needing approval for $172 and post-change E3 offering $167.20 credit or an exchange), started beside the old version and health-checked, so that the change is checked before it serves traffic.
63. As Sim Hours, I want traffic switched to the new version once it is healthy with no delivery dropped or answered twice during the switch, so that availability holds through the change-over.
64. As the developer, I want the old version to drain for about 30 s and then stop, with its unfinished pending jobs picked up by the new version under each ticket's governing policy, so that deferred work survives the switch.
65. As Sim Hours, I want `report_change_live` called with the change's `order_id`, version and commit once the switch is done, so that the change is reported live early in the shift.

### Guiderails

66. As the developer, I want a kill switch that makes the live version hand every ticket to a person while still answering every delivery, so that if the desk misbehaves mid-run it stops moving money without missing deliveries.
67. As Halden Trail, I want the app to use only the app token on live services and the harness to use only the factory token on practice services, so that building never touches live state.

## Implementation Decisions

- **Runtime:** Node 24, TypeScript. Money is integer cents throughout; no floating-point money.
- **Front door module:** an HTTP layer (Hono or Express) that captures the raw body, verifies the Standard Webhooks signature with the `standardwebhooks` library, enforces the ±300 s window and the `webhook-id` replay rule (ADR 0005), then hands the request to the official MCP SDK's Streamable HTTP transport in stateless mode. It exposes `describe`, `submit_order`, `order_status`, `deliver`. No bearer token is expected on inbound calls.
- **Harness state:** one SQLite store for orders (keyed by `order_id`), products, versions, the live-version pointer per product, `webhook-id` records with body hashes, and deliveries keyed by `request_id` with an `in_progress` / done state and the stored first response.
- **Order pipeline:** `submit_order` persists the order and returns at once; a background runner moves it through the stages discover, build, test, deploy (and switch for change orders), updating `order_status` and appending one ledger line per stage run.
- **World client (the single adapter):** all calls to the world (`view`, `ask_person`, `mark_build_complete`, `report_change_live`, the help desk, payments and team chat services, `practice_reset`) go through one MCP client module parameterised by world URL and token (factory or app). It reads tool input schemas from `tools/list` at run time rather than hard-coding them. The fake world used in tests implements the same interface. When the full Factory contract lands (world fields `webhook_secret`, `inbound_url`, `inbound_secret`, app webhooks and health checks) it is absorbed here and in the front door without reshuffling the rest.
- **Discovery:** `view` first (its answer kept under `records/world/<run_id>/`), then a fixed question list per persona (stories 13–16), each question ≤ 500 characters, total well under the 60-question cap per order; answers appended to the order's conversation file; the mold is written from the brief plus the answers, with a source per rule and defaults marked.
- **Reference desk (ADR 0001):** a separate program in the harness repository, clearly labelled as interim scaffolding. Each version runs as its own child process on its own localhost port with a health endpoint, receiving deliveries from the front door over local HTTP in the same shape as `deliver`.
- **Product store (ADR 0002):** one SQLite store per product shared by all its versions, holding ticket claims (a lock row with a ~90 s lease taken in a single transaction before any side effect), one stored ticket decision per ticket, pending approvals, and pending jobs.
- **Ticket reading (ADR 0004):** a model call with a strict output schema producing only facts; low confidence or an unclassifiable ticket leads to "hand to a person". Model access via the order's `model_gateway` when present, else a small fast model on the developer's key.
- **Ticket decision:** a pure function of (ticket reading, order facts, customer return history, governing policy, `virtual_now`) returning action, amount in cents, clauses, and whether approval is needed. Amount order and rounding as in story 45.
- **Policy:** versioned data with an effective-from virtual time; the governing policy is chosen by the ticket's opened time (help-desk created time, else the delivery's `virtual_now`) and kept for the ticket's life (ADR 0003). Policy settings are the only change surface for change orders.
- **Idempotency keys:** deterministic, of the form product, key version, action, ticket, line (e.g. `halden:v1:<action>:<ticket>:<line>`); never derived from `request_id` or `webhook-id`.
- **Follow-ups:** a delivery about a ticket already decided re-reads the thread; only an answer that completes an open offer produces a new decision; otherwise the ticket is handed to a person. A plain repeat returns the stored decision.
- **Outage handling:** world calls retried with backoff up to ~60 s per delivery; then the delivery answers `deferred` and the rest becomes a pending job finished by whichever version is live.
- **Label fee default (open question to Sam/Tomás):** issue the label at no charge and deduct $8 from the refund or credit, matching E1's single $172 refund; discovery answers may override.
- **Rejected approval default:** hand to a person with a note; Tomás's answer may override.
- **Change orders:** a model maps the change text to policy settings; code validates ranges and completeness; the new policy is committed to the harness repository as a new version; the gate runs; the new child process starts; on health, the live pointer flips; the old version drains ~30 s then stops; `report_change_live` is sent with the change's order id, version and commit.
- **Release records:** name the harness repository and commit, the webhook URL and health endpoint under `HARNESS_PUBLIC_URL`; notes state it is the interim reference desk. The harness repository therefore needs a GitHub remote before Wednesday.
- **Time zone:** the shop runs on US Eastern; day counts use `America/New_York`.
- **World records:** each run's `tools/list` for both tokens, the `view` answer and the gate smoke test's answers are kept under `records/world/<run_id>/` (never a token or URL), so the fake world follows the real shapes. Service tool names differ between the World Viewer and the contract page (`payments_refund_line` / `payments_refund`, …): the desk resolves them from the run's `tools/list`.
- **Records on disk:** ledger lines per product, delivery lines per run, conversation lines per order, appended as they happen; committed to the harness repository after the run.
- **Kill switch:** an environment flag read per delivery that forces "hand to a person" for every ticket.
- **Hosting:** the developer's machine behind ngrok's free static domain (`*.ngrok-free.app`). There is no domain of our own, so a named Cloudflare tunnel is not possible; a quick tunnel changes address on every restart. Backup: Tailscale Funnel.

## Testing Decisions

- **What makes a good test:** it drives a public seam and asserts observable outcomes (front-door answers, the fake world's end state, the returned ticket decision), never internal modules, private functions or database rows directly. Tests survive refactors of everything behind the seam.
- **Seam A, front door end to end:** tests send signed MCP calls exactly as Sim Hours would, against the harness wired to an in-memory fake world (implementing the world client interface and recording every state-changing call with its idempotency key) and a fake ticket reader returning fixed readings. They cover: signature failures, stale timestamps, replayed and retried `webhook-id`s; `describe` and `order_status` shapes and timing; repeated `order_id`; the full new-product order through to `mark_build_complete`; repeated `request_id` before and after completion; duplicate `approval.decided`; tickets re-sent under new request ids; concurrent deliveries for one ticket; a change order switching versions under continuous deliveries with none dropped and every one attributed; pending jobs surviving the switch; 503 bursts ending in `deferred` then completion exactly once; the hidden-instruction ticket; the kill switch; a failing gate ending in `failed`.
- **Seam B, ticket decision:** table-driven tests for E1–E10, post-change E1 and E3, and clause edges: day 0/30/31/60/61, day 45 in and out of the holiday window, the one-year defect limit, amounts of exactly $250 and $150 under each policy, R6 cap with partial prior refunds, R7 with R12 together, gift with defect, final sale with defect, every R11 trigger, the "more than 3 returns" boundary.
- **No test seam on the model's ticket reading:** a small evaluation script runs sample tickets (the ten examples plus the hidden-instruction and ambiguous cases) through the real model and reports field agreement; it is run by hand, not in the suite.
- **Prior art:** none in this repository yet; these tests establish the patterns.

## Out of Scope

- A harness-built Halden Trail product repository, the GitHub App identity, issues per product (before Saturday, separate spec).
- Model-driven discovery for an unknown client, the separate examiner, hidden checks, mutation testing (Friday pass).
- Per-run budget enforcement beyond the kill switch; cost optimisation and routing changes.
- The container image and sandbox run (Final 2).
- `RESULTS.md`, `CLAIMS.md`, `DESIGN.md`, `RELEASES.md` write-ups (final submission).
- General policy changes beyond the Halden Trail policy settings.

## Further Notes

- Deadline: Wednesday 2026-12-16 20:00 UTC; up to 3 runs, mark the one to submit.
- Developer setup outside the code: install and log in to `gh` and create the private harness repository; install `ngrok`, add its authtoken (kept outside the repository) and claim the free static domain; register the harness in Sim Hours and store the `whsec_` secret in `.env` (never committed).
- Run the contract-check scenario as the first end-to-end test once Sim Hours announces it.
- Watch for the published Factory contract; when it lands it becomes one ticket against the world client and front door.
- The reference desk later serves as the examiner's oracle for checking the harness-built Halden Trail product.
