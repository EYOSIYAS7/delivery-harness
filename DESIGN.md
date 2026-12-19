# Design

The harness takes a client's order from Sim Hours (Factory contract v1), finds out what the client needs by asking
their people, has coding agents build the app in a repository of its own, checks it against checks the builder never
sees, deploys it, serves its live traffic, and ships change orders while it is live. Every step writes a ledger line
(`ledger/<product>.jsonl`); decisions are recorded in `docs/adr/`.

```
Sim Hours ──relay──▶ front door ──▶ order pipeline: discover → build → check (gate) → test → deploy ──▶ live version
   ▲                    (MCP)          │            │          │                        │                 │
   └──── deliveries, change orders ────┘      molds/  GitHub App repo   runs/checks/          versions (processes)
```

## Front door and transport

`src/front-door.ts` serves the Factory contract's tools over MCP (Streamable HTTP, stateless). Sim Hours cannot reach
this machine, so calls arrive through the **Relay** (`src/relay/relay.ts`, ADR 0006): the harness connects out, long-polls
`endpoint_inbox_next`, acknowledges each item and replies. Two pollers run; after failures they back off 1, 2, 4, 8,
16, then 30 s with jitter. `submit_order` is answered at once (`accepted`) and the work runs in the background, so the
relay's 10 s deadline is always met. State is kept per run in SQLite (`workdir/harness.db`, ADR 0007), so a restart
resumes unfinished orders (`OrderPipeline.resumeUnfinished`).

All calls to a run's world go through one adapter, `src/world/world-client.ts`: a 30 s connect timeout on every fetch
(`src/network.ts`), retries on connection failures, and patient retries (2–40 s) whenever the world says it is busy
(HTTP 503/429). A failure that may have reached the world is never repeated blindly.

## Discovery and the mold

`src/discovery/`: `opening.ts` reads the brief and the people (`view`), both tool lists, the policy pages and a few
sample records. `planner.ts` asks a model which topics are still open and writes the next questions; each answer is
appended to `conversations/<run>/<order>.jsonl`. The budget is 45 of the world's 60 `ask_person` calls, and discovery
stops early when the planner finds nothing open. `mold-writer.ts` turns the conversation into the **mold**
(`molds/<product>/v1.md` and `.json`): the rules (R1…), money and approval settings, channels, scheduled jobs and every
delivery kind with its payload, each rule citing the answer or page it came from (`mold-schema.ts` refuses a rule with
no source). Nothing in discovery is specific to one client: no scenario's rules are written into the harness.

## Stages and routing

`src/orders/order-pipeline.ts` runs the stages in order and writes one ledger line per stage (and one per builder
session). Models are chosen per stage from a chain (`src/models/config.ts`, ADR 0010), each account capped
(`OPENROUTER_CAP_USD`, `SUBSCRIPTION_CAP_USD`), falling back along the chain on failure or cap:

| Stage | Chain |
|---|---|
| discovery, examiner, reader | OpenRouter Haiku 5.5 (reasoning off) → subscription Claude Code (`claude -p`, no tools) Haiku |
| implement | Claude Code on OpenRouter Haiku 5.5 → subscription Haiku → subscription Sonnet |
| change_edit | Claude Code on OpenRouter Haiku 5.5 → subscription Haiku |

Routing changes and their reasons are listed in `RESULTS.md` (from git history); the per-run attempt log in
`.scratch/larkspur-final/issues/12-scouting-and-graded-runs.md` records what each change fixed.

## Build

`src/build/`: the harness's own GitHub App (`src/github/github-app.ts`) creates the product repository in the
`eyosiyas-factory` organization and opens one issue per piece of work from `plan.ts`; GitHub shows them as made by
the App's bot. The harness commits the app runtime (`runtime/`, the plumbing every product shares) and the mold, then
each issue runs as a Claude Code session (`implement-stage.ts`) in its own working copy, inside `bwrap`, with only
file tools and the product's own tests allowed (`prompt.ts`), at most 30 turns and a dollar cap each. The product's
own tests must pass.

## Checks: where they live and how the builder is kept from them

The examiner (`src/examiner/examiner.ts`, a separate model call that sees the mold, never the code) writes check cases
from the mold: for each rule, the requests to send, the fake world's answers, and the actions expected. They are
written to **`runs/checks/<product>/<version>/` in this harness repository**, never in the product repository, and
are written only after the build. `check-stage.ts` runs the built app as a black box against each case's fake world,
plus derived variants (the same request sent again; a service failing once with 503). Failures go back to the builder
as check names and rule ids only, for at most two repair rounds. Then bugs are planted in copies of the app to see
whether the checks catch them. `checks-report.json` keeps every check's result and reason.

**The gate.** By default the gate is advisory (the developer's decision, Dec 19): if checks still fail after the
repairs, the best version is released and its note starts `ADVISORY GATE:` with the failing ids
(`HARNESS_GATE=blocking` restores the blocking gate). Practice tests on the world's practice copy
(`src/gate/gate-stages.ts`: reset, a smoke test of idempotency) run before deploy.

## Deployment and the traffic channel

Each version runs as its own local process (`src/versions/desk-processes.ts`, ADR 0002), sharing one product store,
and must pass a health check (`deploy-health`). `version-store.ts` keeps the versions and one live pointer per
product; `deploy-release` marks the build complete in the world (`mark_build_complete`). Deliveries from Sim Hours
reach the front door through the relay and are handed to the live version (`src/deliveries/deliveries.ts`); each is
recorded in `deliveries/<product>.jsonl` with the version that served it. The app reaches the live world and the
ticket reader only through the harness (`src/desk-services/`, ADR 0008), so no token is ever in the app's code.

## How a change goes live

`src/change/change-stages.ts` (ADR 0009): the mold is updated from the change order (`change-mold.ts`, with a
follow-up question when the change leaves something open), the builder edits the product from the live commit on a
branch (`change-edit.ts`), the examiner writes checks from the new mold and the changed product must pass them, then
the new version (`1.1.0`) starts beside the old one, takes traffic once healthy, `report_change_live` is called, and
the old version drains for 30 s and stops (`deploy-switch`). Any failure leaves the live version as it was.
