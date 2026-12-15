# Handoff: Halden Trail interim (2026-12-15, after ticket 04)

Deadline: **Wed 2026-12-16 20:00 UTC**, the marked Halden Trail run in Sim Hours.
Spec: `spec.md` in this folder. Tickets: `issues/NN-*.md` (status and blockers at the top of each).

## Done (on `main`, all green: `npm run build && npm test`, 115 tests)

| Ticket | Commit | What exists |
|---|---|---|
| 01 Signed front door answers `describe` | `4afe33d` | `src/front-door.ts`: Hono + MCP SDK web-standard Streamable HTTP transport, stateless, JSON responses at `/mcp`. Standard Webhooks verification on raw bytes (`src/signature.ts`), ±300 s window, `webhook-id` rule of ADR 0005 (`src/webhook-id-guard.ts`, SQLite in `src/harness-store.ts`). `describe` in `src/mcp-server.ts` / `src/identity.ts`. Config `src/config.ts`, entry `src/main.ts`. |
| 02 Ticket decision under policy v1 | `8956e62` | `src/reference-desk/`: pure `decide()`, policy as data + `governingPolicy()`, integer-cents money, day counting, replies. Seam B tests in `test/reference-desk/`. |
| 04 New-product order through discovery | `bb8e8ce` | See below. |

### Ticket 04, what is there now

- **World client** `src/world/world-client.ts`: `WorldClient` interface (`listTools`, `call`, `close`), `ConnectWorld = ({url, token}) => WorldClient`, `checkArguments` against `tools/list` schemas, real `connectMcpWorld` (MCP client, token as `Authorization: Bearer`, an assumption). Fake: `test/fake-world.ts` (`createFakeWorld({personas, unreachable})`, records every call with its token; `latch()` to hold a persona mid-answer). The fake only offers `view`, `ask_person`, `mark_build_complete`: **extend it for 05** (`practice_reset`, `payments_get_order`, `teamchat_post`, idempotency-key behaviour).
- **Orders** `src/orders/`: `order-store.ts` (orders table in the harness store, `submitOrderInputSchema`, world tokens kept only there), `order-pipeline.ts` (`OrderPipeline`: `submit`/`status`/`resumeUnfinished`/`close`; runs `Stage`s in the background, one ledger line per stage run; `StoppedError` for shutdown), `stages.ts` (`stagesFor(kind)`: new_product = `[discoverStage()]`, change = `[]`).
- **Order end state:** after the last stage, the order goes `live` only if the last `StageResult` carries `release`; otherwise it ends `failed` ("no stage yet that builds and releases"). **05's deploy stage must return `release`** (and should have called `mark_build_complete`).
- **Discovery** `src/discovery/`: `halden-trail.ts` (23 questions + mold entries as data), `discover-stage.ts` (asks via `ask_person`, one retry after 500 ms, resumes without re-asking), `mold.ts` (deterministic reading: numeric contradictions, phrase-pattern options for open decisions).
- **Records** `src/records.ts`, under `records/` (`HARNESS_RECORDS_DIR`): `ledger/<product>.jsonl`, `conversations/<order>.jsonl`, `molds/<product>/v1.md`. `safeName` escapes ids with `%hh`.
- **FrontDoorOptions** gained `connectWorld`, `recordsDir`, `commit` (ledger commit from `git rev-parse HEAD` or `HARNESS_COMMIT`, falls back to `unknown`).
- **Seam A helpers** in `test/seam-a.ts`: `startTestFrontDoor` (defaults to a fake world and a temp records dir), `connectSignedClient`, `orderStatus`, `waitForStatus`. Tests in `test/orders.test.ts`.

Assumptions to confirm are listed in each ticket's `## Comments` (01, 02, 04). The ones most likely to bite against the real Sim Hours: world auth as bearer token; `ask_person` answer read from an `answer` field; refusal shapes (401/-32001, 409/-32002); `harnesses`/`models` as string arrays. The real `connectMcpWorld` has no test of its own; the contract check is its first.

## Next

1. **Ticket 05: gate and first version live** (agent, unblocked). Reference desk as its own child process per version with a health endpoint (ADR 0001, clearly labelled scaffolding); one product store per product (ADR 0002); gate stages (decision tests, `practice_reset`, practice smoke test, health), each a ledger line; live pointer; `mark_build_complete` with an honest release record (harness repo URL, harness commit, notes saying interim reference desk). Add to `stagesFor("new_product")` after `discoverStage()`. From the 04 review: **refuse to release when the commit is `unknown` or the tree is dirty.** Seam A tests for the passing path and a failing gate.
2. Then 06 → 07/08/09/10 → 11 → 12. Ticket 03 blocks only 12 (there is no 13).
3. **Ticket 03: register in Sim Hours** (human, the developer). Do it early, in parallel with 05: it tests the guessed contract shapes above against the real Sim Hours before 05–11 build on them.
   - `gh repo create` (private) and push `main`; put the URL in `.env` as `HARNESS_REPO_URL`.
   - `cloudflared` named tunnel → `localhost:8787`.
   - Register a "Harness (Factory contract v1)" with `https://<tunnel-host>/mcp`; put the secret in `.env` as `SIMHOURS_WEBHOOK_SECRET` (see `.env.example`).
   - `npm run build && npm start`; check registration's `describe` succeeds. Run the contract-check scenario once it is announced.

## How work is done here

- `/mattpocock-skills:implement <ticket path>`: TDD in vertical slices at the spec's agreed seams (Seam A: signed MCP calls against the running front door with the fake world; Seam B: `decide()`), typecheck often, full suite at the end, two-axis `code-review` (standards + spec sub-agents), fix real findings test-first, tick the ticket's checklist and add `## Comments`, commit to `main`.
- Use the glossary's words (`GLOSSARY.md`; e.g. the test latch is not called "gate"); flag ADR departures in the ADR itself.
- Stack: Node 24, TypeScript 7 (`tsc`), vitest 5, `@modelcontextprotocol/sdk` 1.32, `standardwebhooks`, Hono 5, `node:sqlite`, zod 4. `tsconfig.json` is strict with `exactOptionalPropertyTypes`. MCP tool answers must be type aliases (not interfaces) to fit `structuredContent`.
