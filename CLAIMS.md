# Claims

Each claim names the file that shows it. Figures come from `ledger/`, `deliveries/`, `RELEASES.md` and `RESULTS.md`
(the last two generated from the first two by `scripts/releases.ts` and `scripts/results.ts`).

## What the harness does

| # | Claim | Evidence |
|---|---|---|
| C1 | The harness creates each product repository and its issues under its own GitHub App identity, not a person's. | `src/github/github-app.ts`; `src/build/implement-stage.ts`; build notes in `ledger/contract-check-shop-dfef392d.jsonl` (repo `eyosiyas-factory/contract-check-shop`, branch per run) and `ledger/larkspur-pantry-5efb7ec1.jsonl` |
| C2 | Discovery asks the client's people, works for any client (no scenario rules in the code), and records every question and answer. | `src/discovery/`; `conversations/<run>/<order>.jsonl` (e.g. `conversations/01a28f19-8227-735a-a7b0-bc55f495f7bd/`, Larkspur: 20 questions) |
| C3 | Every rule in a mold cites the answer or policy page it came from; a mold with an unsourced rule is refused. | `src/discovery/mold-schema.ts`; `molds/<product>/v1.json` |
| C4 | Checks are written by a separate examiner call from the mold (never the code), after the build, and kept outside the product repository; the builder only ever sees failing check names and rule ids. | `src/examiner/examiner.ts`, `src/examiner/check-stage.ts`; `runs/checks/<product>/<version>/` |
| C5 | A builder session cannot read the harness folder (checks, `.env`, database) or key folders: it runs in `bwrap` with those replaced by empty folders and only its working folder writable, with file tools and the product's tests only, capped in turns and dollars. | `src/models/sandbox.ts`, `src/build/prompt.ts`, `src/build/implement-stage.ts` |
| C6 | Each stage and each builder session writes a ledger line with model, route, tokens, cost (and its kind) and time; the totals in `RESULTS.md` are computed from those lines. | `src/orders/order-pipeline.ts`; `ledger/*.jsonl`; `scripts/results.ts` |
| C7 | Models are routed per stage along a chain with per-account caps and fallback; each routing change is in git with its reason. | `src/models/config.ts`, `src/models/router.ts`, `docs/adr/0010-model-routes-and-caps.md`; `RESULTS.md` "Routing changes and why" |
| C8 | A deployed version runs as its own process behind a live pointer; deliveries go to the live version and each is recorded with the version that served it. | `src/versions/`, `src/deliveries/deliveries.ts`; `deliveries/*.jsonl` |
| C9 | A change order goes live without downtime: the new version starts beside the old one, takes traffic once healthy, and the old one drains 30 s. | `src/change/change-stages.ts`, ADR 0009; `deploy-switch` lines in `ledger/halden-trail-145bfd75.jsonl`; `RELEASES.md` |
| C10 | Halden Trail (interim) scored 94 on run `01a27fd9-9e8f-73e7-a699-7058de365773`: 47 deliveries, change 1.0.0 → 1.1.0 switched live. | `deliveries/halden-trail-145bfd75.jsonl`, `ledger/halden-trail-145bfd75.jsonl`, `RELEASES.md` (scaffolding: see G1) |
| C11 | Failures are handled, not hidden: every graded and practice attempt since Dec 18, what failed and the harness change it led to, is logged. | `.scratch/larkspur-final/issues/12-scouting-and-graded-runs.md`; `git log` |
| C12 | Calls to the world and to Sim Hours ride out slow and busy periods: 30 s connect timeout, retries with growing waits, busy answers (503/429) retried 2–40 s, relay polls backing off to 30 s; nothing that may have reached the world is repeated blindly. | `src/network.ts`, `src/world/world-client.ts`, `src/relay/relay.ts`, `test/world-connect.test.ts`, `test/relay.test.ts` |

## Larkspur Pantry (final)

LARKSPUR_RESULT

## Known gaps and disclosures

| # | Gap | Where |
|---|---|---|
| G1 | **Scaffolding in the interim.** Halden Trail and the Dec 16 contract checks were served by the *reference desk*, a refund app written by hand, not a harness-built product; Halden's discovery asked a fixed list of questions scripted for Halden. Those releases say "reference desk" in `RELEASES.md`. Larkspur uses the built path only. | ADR 0001, `src/reference-desk/`, `RELEASES.md` |
| G2 | **Advisory gate.** By the developer's decision (Dec 19) a version whose checks still fail after two repair rounds is released anyway, so a graded run is not left with no app; its release note starts `ADVISORY GATE:` and lists the failing checks. `HARNESS_GATE=blocking` restores the blocking gate. | `src/config.ts` (`gateAdvisory`), `src/examiner/check-stage.ts`; `check` lines in `ledger/` |
| G3 | **Examiner and builder are the same model family** (Haiku 5.5) since Nemotron was dropped on Dec 19 (malformed JSON, failed lookups). The examiner still sees only the mold and the builder only check names, but a shared blind spot is more likely. | `src/models/config.ts`, ADR 0010 |
| G4 | **`~/.claude` is visible (read-only) inside the builder sandbox**: Claude Code needs its own settings; key folders (`.ssh`, `.aws`, `.gnupg`, `.config/gh`, `.netrc`, the harness's key folder) are hidden. | `src/models/sandbox.ts` (`secretFolders`) |
| G5 | **Personal subscription.** The fallback routes use the developer's own Claude Pro subscription (`claude -p`), allowed by the team on 2026-12-18, capped at 12% of the weekly limit. Its cost is recorded as `api_equivalent` (not charged); the cap (`SUBSCRIPTION_CAP_USD`) is not calibrated against `/usage`. | `src/models/claude-code-chat.ts`, `src/models/config.ts`, `.env.example` |
| G6 | **No built product completed the contract check end to end**: 15 practice attempts on Dec 18–19 each found a different failure (logged with its fix); the best reached the practice reset after an advisory release. | issue 12 log; `ledger/contract-check-shop-*.jsonl` |
| G7 | **Larkspur attempts 1–4 scored ≤ 11.** 1: Sim Hours busy, `view` failed; 2–3: the mold reply was eaten by the model's adaptive reasoning; 4: Sim Hours never sent the order. Each fix is in git. | issue 12 log; `ledger/larkspur-pantry-*.jsonl`; commits `502d617`, `37104c4`, `19ed64c`, `c8e6170` |
| G8 | **Debrief misses.** Halden Trail run `01a27fd9`: one ticket, TK-125, handled wrongly (the only miss in its debrief). Larkspur: see above. | issue 14 |
| G9 | Ledger lines written before Dec 18 carry no run id; `RELEASES.md`/`RESULTS.md` take it from the harness database (`orders.product_id → run_id`). `build` lines carry no tokens: a build's model cost is on its `implement/#n` lines. | `scripts/records-read.ts` |

## A note to a client

We would build your desk the way this harness did for Larkspur Pantry: we ask your people what they need and keep
every answer, write each rule down with who said it, have the app built by agents in a repository of its own, and
check it with tests the builders never see before it takes your traffic. Changes go live beside the running version,
with no downtime. What we would tell you plainly: on Larkspur the checks were advisory (a version with failing checks
could go live, and we say which checks failed), and our record of failures is in the open, in the attempt log, because
that is how the harness got better.
