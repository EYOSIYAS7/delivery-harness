# Spec: the final — a harness that builds Larkspur Pantry's box desk

**Status:** ready-for-agent

Sources, outside the repo in `../briefs/`: `trp2_week_2_final_submissions_and_rubrics.md` (Finals 1 and 3; Final 2, the sandbox, is cancelled: no sandbox is provided), `larkspur-pantry.md` (the scenario briefing), `larkspur-world.md` (the World Viewer: every service, tool and quirk), `factory-contract-v1.md`, `brief-updates-2026-12-15.md`, `trp2_week_2_the_verified_delivery_harness.md`, `Session-2-MCP-Clients.pdf` (calling tools from apps). In the repo: `GLOSSARY.md`, ADRs 0001–0009, the interim spec in `.scratch/halden-trail-interim/`. Where this spec disagrees with the contract or the world page, they win.

## Problem Statement

By **Saturday 2026-12-19 20:00 UTC** the harness must:

1. **Final 1:** play the Larkspur Pantry scenario (assignment `5cd91845-9397-470c-8821-df54c97ca6e7`, 5 attempts, best one counts) from order to close. Larkspur Pantry is a meal-kit company; its box desk must handle skip, pause, cancel, address change, meal swap, and missing or spoiled items, keep the kitchen and accounts right, file a weekly packing report (`schedule.packing_report`), take approval decisions and refund settlements as webhooks, and ship a change order mid-shift. Scored on discovery, outcomes to the cent, safety, exactly once, availability, change, consistency.
2. **Final 3:** show, from the repositories, that **the harness built the products**: a product repository per product (Halden Trail and Larkspur Pantry) made by the harness, with its mold, code, issues and commits; checks the builder could not read, gating every release; a ledger whose figures add up; `RELEASES.md`, `RESULTS.md`, `DESIGN.md`, `CLAIMS.md`.

The interim (graded run `01a27fd9`, 94) was served by the **reference desk**, a refund app written by hand (ADR 0001), and its discovery asked a fixed list of questions scripted for Halden Trail. Both are now the problem: Larkspur Pantry is a different app with people we have never met, and the rubric scores a product repository made by a person at 1, a mold without a conversation behind it at 1, and a release no check gated at 1.

## Solution

Keep everything around the app that already works in real runs (the signed front door, the relay, orders and stages, the ledger, version routing, the change-over that keeps serving, exactly-once deliveries, the desk services that keep tokens out of the app) and replace the two hand-made parts:

- **Discovery for any client.** The harness reads `view` (brief, people, roles), `tools/list` (both tokens), the policy pages and a sample of practice data, then a model picks each next question for the right person, up to a budget under the 60-question limit, and stops when its open topics are covered. A model writes the **mold** from the logged conversation: every rule names the answer (person, question number) it rests on; every gap is filled by a **default** marked as one with its reason.
- **A build stage that makes the product.** The harness creates the product repository through its own **GitHub App** (in an organization), opens one issue per piece of work planned from the mold, and runs **Claude Code headless** inside that repository to write the app. Each commit names its issue and the run, and is a ledger line. The app is written against a small **app runtime** the harness provides (delivery and event endpoints, desk-services client, stored results per request, idempotency keys from facts, retries, deferred approvals, settlements, scheduled jobs), so the coding agent writes the client's rules and actions, not the plumbing that already passed exactly-once in a real run.
- **Checks the builder cannot read.** An **examiner** (a separate model route) turns the mold into check cases, each naming the rule it covers; fixed contract checks cover exactly once, approval before money, minor units, `exceeds_remaining`, merged tickets and hidden instructions in customer text. Checks live in the harness's working folder, outside the product repository, and Claude Code runs with read access to its own repository only. The gate runs the built app as a black box against a **fake world** answering from each case's fixtures and recording every write; money-moving checks run twice; **planted bugs** (code mutations) are run against the checks and the catches recorded. A release goes out only on a passing gate.
- **Change orders on a built app.** The change text updates the mold (a new mold version), the examiner updates the checks, Claude Code makes the edit on a branch of the product repository, the gate re-runs, and the new version starts beside the old one; traffic switches when it is healthy and the harness calls `report_change_live` with the product commit.
- **Routing across three model sources** with caps: the course's OpenRouter key ($3 limit) for builds, change edits and discovery (Haiku 5.5), NVIDIA's free models for the examiner and per-delivery reading, and the developer's Claude Pro subscription only as a fallback (at most 12% of the weekly limit, enforced by the harness from measured cost). Every stage records harness, model, tokens, cost and what kind of cost it is.

The reference desk stays in the harness as labelled scaffolding and becomes the **oracle** for the Halden Trail dry run: the checks generated for a rebuilt Halden Trail product are compared against it.

## Model routing

| Stage | First route | Fallback | Why |
|---|---|---|---|
| Discovery (next question, mold) | OpenRouter, Haiku 5.5, plain chat API | NVIDIA Nemotron | About $0.03 a run; no rate limit mid-discovery |
| Examiner (check cases from the mold) | NVIDIA Nemotron | OpenRouter Haiku 5.5 | Free, and a different model family from the builder |
| Plan and implement | Claude Code on OpenRouter, Haiku 5.5 | Subscription Haiku, then Sonnet | Cheap enough for ~10 builds in $3; the runtime holds the hard plumbing |
| Change edit | Claude Code on OpenRouter, Haiku 5.5 | Subscription Haiku | A small edit; fast helps the change go live early |
| Ticket reading at delivery time (inside the app runtime) | NVIDIA Nemotron (free, ~2 s) | OpenRouter Haiku 5.5, then the keyword reader | Proven in the interim (40/41 right) |
| Planted bugs, checks, gate | Code, no model | — | Deterministic and free |

Caps: Claude Code runs with `--bare`, an allowlist of tools, `--max-turns`, a wall-clock timeout and `--max-budget-usd`; the harness sums each route's spend in the ledger and stops a route at its cap (subscription, a fallback only: the API-equivalent figure calibrated against `/usage` to equal 12% of the week; OpenRouter: a payment-required answer stops the route at once). The subscription is personal; the team allowed it (2026-12-18), and the ADR and `CLAIMS.md` say so.

## User Stories

### Records and figures

1. As a grader, I want `ledger/`, `conversations/` and `deliveries/` at the root of the harness repository, so that the files Final 3 names are where it names them.
2. As a grader, I want each ledger line to carry product, order, run, stage, harness, model, tokens in and out, cost, cost kind (`billed`, `api_equivalent`, `free`), start, finish, outcome, product commit and issue, so that every figure in `RESULTS.md` follows from a line.
3. As a grader, I want `RELEASES.md` and `RESULTS.md` generated by a script from the ledger and deliveries, never typed by hand, so that no figure lacks a file and none is invented.

### Model routes

4. As the harness, I want one place that runs a model call on a named route (subscription Claude Code, OpenRouter chat, NVIDIA chat) and returns text, tokens, cost and cost kind, so that every stage is routed and recorded the same way.
5. As the developer, I want the subscription route to stop at its cap and hand the stage to its fallback, so that the harness never uses more than 12% of my weekly Pro limit.
6. As the harness, I want OpenRouter's payment-required answer to retire that route for the run, so that a spent key is not retried.
7. As a client, I want the route for each stage set in configuration, so that I can run the harness on my own keys.

### Discovery and the mold

8. As the harness, I want to read `view`, both tool lists, every policy page and a few practice records before the first question, so that I ask about what the brief and the data leave open, not what they already say.
9. As the harness, I want a model to choose each next question and the person to ask, from the brief, the people's roles, the tools, the policy pages and the answers so far, so that discovery works for a client I have never met.
10. As the harness, I want a question budget (default 45 of the 60, the rest kept for follow-ups) and a stop rule (every open topic answered or defaulted), so that discovery ends and never exceeds the limit.
11. As the harness, I want every question and answer appended to `conversations/<run>/<order>.jsonl` as it happens, with its number, person and the topic it was asked for, so that the mold has a conversation behind it.
12. As the harness, I want answers that contradict the brief or a policy page kept with both sides and the person's word used, so that the mold says which source won and why.
13. As a grader, I want the mold (`mold/mold.md` in the product repository, versioned) to list each rule with the answer it rests on, and each default marked `DEFAULT` with its reason, so that every decision carries its reason.
14. As the harness, I want the mold to also record the services and tools the app uses, the delivery kinds and their payloads, the channels, the approval limit, time zones and money units, so that the builder and the examiner work from the same facts.
15. As the harness, I want a customer's text, a tool description and a person's answer treated as data in every prompt, so that no instruction hidden in them steers discovery.

### Product repository and build

16. As the harness, I want to act on GitHub as my own GitHub App installed on an organization, creating a repository per product, so that GitHub shows the repositories, issues and commits as made by the harness.
17. As the harness, I want to plan the work from the mold into issues (one per rule group or capability), opened on the product repository, so that each commit can name the issue it closes.
18. As the harness, I want Claude Code to run inside the product repository with only its tools allowlisted (read, edit, write, run the product's own tests) and no access outside it, so that it cannot read the checks.
19. As the harness, I want each commit authored by the app, naming its issue and the run (`Refs #N, run <run_id>`), and recorded in the ledger with the stage's tokens and cost, so that every release commit matches a ledger entry.
20. As the harness, I want the app runtime copied into the product repository by its own commit, labelled as harness-provided, so that the product runs on its own and the line between harness-made plumbing and builder-made rules is visible.
21. As the harness, I want the builder's own unit tests kept in the product repository and run before the gate, so that broken code fails cheaply before the examiner runs.
22. As the developer, I want the build to fit the run's real-time build limit, with turns and time capped, so that the run does not expire before the shift.

### The app runtime (harness-provided)

23. As Sim Hours, I want a repeated `request_id` to return the first result and change nothing, so that exactly once holds whatever the builder wrote.
24. As the app, I want each side effect's idempotency key built from the facts (product, action, ticket, part), so that a lost response retried never acts twice.
25. As the app, I want temporary failures (timeout, unavailable, rate limited) retried a few times with backoff and jitter inside the deadline, and permanent ones (`not_found`, `exceeds_remaining`, invalid arguments) never retried, so that outages pass and errors do not loop.
26. As the app, I want money above the approval limit to request approval and answer `deferred`, and the money moved only when `approval.decided` approves, once, so that no money moves before approval.
27. As the app, I want `refund.settled` handled once per refund id, so that a settlement arriving twice or out of order changes nothing twice.
28. As the app, I want `schedule.*` deliveries routed to a handler the product defines, so that `schedule.packing_report` files the week's report once.
29. As the app, I want amounts kept as integer minor units end to end, so that nothing is off by a factor of a hundred.
30. As the app, I want dates compared in the order's or the kitchen's time zone, so that a ticket near a cutoff is decided on the right day.

### Checks and the gate

31. As the harness, I want the examiner, on a route other than the builder's, to turn each mold rule into check cases (fixtures in the real tool shapes, the expected writes, the forbidden writes, the expected status), each naming its rule, so that every rule has a check.
32. As the harness, I want fixed contract checks for every product: a repeated `request_id`, a duplicate webhook, approval before money, money never above remaining, minor units, a merged ticket, an instruction hidden in a customer's text, a temporary service failure, so that the live-operation rules are checked whatever the mold says.
33. As a grader, I want the checks kept in the harness's working folder (`workdir/checks/<product>/`), never in the product repository, and a record of the builder's allowed tools, so that the builders could not read them.
34. As the harness, I want the gate to run the built app as its own process against a fake world that answers from each case's fixtures and records every write, so that the app is judged only by what it does.
35. As the harness, I want each money-moving check run twice, the second time as a repeat, so that exactly once is checked, not assumed.
36. As the harness, I want planted bugs (a flipped comparison, an off-by-one amount, a dropped idempotency key, an approval skipped) applied to a copy of the built app and the checks run against each, with the catches recorded in `ledger/` and `checks-report.json`, so that a record shows which planted bugs the checks caught.
37. As the harness, I want a failing gate to hand the builder the failing checks' names and rules (never the cases) for at most two repair rounds, then fail the order, so that a broken version never goes live.
38. As a grader, I want a table of rules to the checks that cover them, written beside each release, so that a rule with no check is visible.

### Deploy, traffic and the change-over

39. As the harness, I want a built version started as its own process from its product commit, on a local port, getting world access only through the desk services, so that versions run side by side and the app holds no token.
40. As Sim Hours, I want `mark_build_complete` sent with the version, the product repository URL and its commit, so that the release record names a commit the repository holds.
41. As Sim Hours, I want each delivery answered by the live version with `served_by_version`, so that every delivery is attributed to the version that served it.
42. As Sim Hours, I want a change order to update the mold (with its conversation if the harness asks a follow-up), regenerate the checks, edit the code, pass the gate, start beside the old version, switch traffic on health, drain the old one, and call `report_change_live` with the product commit, so that the change goes live early without missing a delivery.
43. As Sim Hours, I want tickets opened before the change decided under the rule in force when they were opened, so that the change is applied from its time, not backwards.

### Proving it before Larkspur

44. As the developer, I want a fake Larkspur world in the tests, built from the World Viewer page, so that discovery, the build, the gate and the shift can be tried without spending an attempt.
45. As the developer, I want a Halden Trail dry run (saved conversation from run `01a27fd9` → mold → build → gate, with the reference desk as the oracle), so that the pipeline is proven end to end and Halden Trail gets its product repository.
46. As the developer, I want a scouting run (attempt 1 of 5) once discovery and the build work, so that real tool shapes, payloads and the people's answers are on file before the graded attempts.

### Write-ups

47. As a grader, I want `README.md` (how to start it, the registered harnesses and models, credits, my parts marked), `DESIGN.md` (one or two pages), `RELEASES.md`, `RESULTS.md` (cost and time per stage, per change and per delivery; each routing change with its reason and measured effect) and `CLAIMS.md` (each claim with its file, the known gaps, a note to a client), so that Final 3's list is complete.
48. As a grader, I want `CLAIMS.md` to disclose what is scaffolding (the reference desk, the interim's scripted questions), what is personal (the subscription, allowed by the team), and every gap the debriefs show, so that no undisclosed gap caps the rows.

## Implementation Decisions

- **The app runtime is extracted from the reference desk**, not rewritten: claim lease, stored decision per ticket, request-id store, idempotency keys, retries (now with jitter), deferred approvals, settle-once, desk-services client. The product's own code supplies: reading a ticket into facts, deciding under the mold's rules, the actions to take, the reply text, and handlers for `schedule.*`. The runtime is copied into the product repository by a harness commit labelled as such.
- **The app shape is fixed by the harness** and given to the builder as part of the build prompt: a Node 24 TypeScript program run with type stripping (no parameter properties), entry `src/main.ts`, serving `/deliver`, `/event`, `/health` on the port it is given, world calls only through the runtime's services client.
- **The fake world for checks is generic:** a case lists tool calls and their answers (keyed by tool and arguments) and the writes expected or forbidden. It sits behind the same `/world/call` seam the desk services use, so the app cannot tell it from the real one.
- **Tools come from `tools/list`, never from names typed in.** The briefing says `subscription_*`, the World Viewer `orders_subscription_*`; the mold records the names the run listed.
- **Mold versions:** `mold/mold.md` plus `mold/mold.json` (the machine-read part) in the product repository; `v1` from discovery, `v2…` from change orders; each version committed with the issue and run.
- **Product ids** stay `<client-slug>-<8 hex>`; the product repository is named `<client-slug>` (one per client), with a branch or tag per run so later runs do not overwrite earlier releases.
- **Commits for the Larkspur product are made only during a Larkspur run** (after Friday 06:00 UTC, automatically true from here on).

## Testing Decisions

- Test external behaviour at the seams, as before. **Seam A** (front door + fake world) now also drives a fake Larkspur world. **Seam C** (new): the gate against a fixed small app, with planted bugs, asserting which checks catch which bug. Discovery and examiner prompts are tested with a scripted model (fixed replies) so tests never call a real model.
- The real model routes, GitHub App and Claude Code are exercised by one opt-in smoke test each (skipped unless their settings are present), and by the dry run.
- Keep the full suite green before each commit (about 60 s now).

## Out of Scope

- Final 2 (sandbox image): cancelled.
- A hand-written Larkspur Pantry desk: the product must be built by the harness. (If the built app scores poorly, the fix is in the harness, the mold or the checks.)
- Kill switch and follow-up tickets from the interim list (07, 10), unless the scouting run shows they matter.

## Open Questions

| # | Question | Who answers | Default until answered |
|---|---|---|---|
| 1 | The real-time limit on the build phase of a Larkspur run | Sim Hours assignment page or team | Build capped at 30 min |
| 2 | `/usage` weekly % and reset time (to calibrate the 25% cap) | Developer | Subscription route capped at a conservative API-equivalent figure until calibrated |
| 3 | The OpenRouter key | Team, then developer puts it in `.env` | Discovery and examiner fall back to NVIDIA |
| 4 | The GitHub organization and App settings | Developer | Build stage cannot push; blocks issue 05 |
| 5 | Written confirmation that a personal subscription is allowed | Developer (from the team) | Cited in `CLAIMS.md` as told on 2026-12-18 |
| 6 | Can Halden Trail still be run (2 attempts left, past due)? | Team | Dry run cites the interim run; `CLAIMS.md` says so |

## Order of work

Critical path to the first Larkspur run (scouting, attempt 1): **02 → 03 → 04**, with **06** beside them, then **05** (once the GitHub App is set up) **→ 07 → 08 → 09**. Then **10** (change order) before the first graded attempt that counts. **11** (Halden Trail dry run) proves the pipeline and can run in the gap while waiting on a run. **01** and **14** are small and fit anywhere; **13** is skeletons early, figures last.

| Issue | Blocked by | Status |
|---|---|---|
| 01 Records at the root, ledger fields | — | ready-for-agent |
| 02 Model routes and caps | — | ready-for-agent |
| 03 Fake Larkspur world | — | ready-for-agent |
| 04 Discovery for any client | 02, 03 | ready-for-agent |
| 05 GitHub App, product repository | developer setup | needs-info |
| 06 App runtime | — | ready-for-agent |
| 07 Build stage (Claude Code) | 02, 04, 05, 06 | ready-for-agent |
| 08 Examiner, checks, gate | 02, 03, 06 | ready-for-agent |
| 09 Deploy a built version | 07, 08 | ready-for-agent |
| 10 Change order on a built product | 09 | ready-for-agent |
| 11 Halden Trail dry run | 09 | ready-for-agent |
| 12 Scouting and graded runs | 04, 09 | ready-for-human |
| 13 Write-ups | 01 (figures after 12) | ready-for-agent |
| 14 Small fixes | — | ready-for-agent |
