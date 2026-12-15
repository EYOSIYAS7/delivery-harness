# Handoff: Halden Trail interim (2026-12-15, after ticket 05)

Deadline: **Wed 2026-12-16 20:00 UTC**, the marked Halden Trail run in Sim Hours.
Spec: `spec.md` in this folder. Tickets: `issues/NN-*.md` (status and blockers at the top of each).

## Done (on `main`, all green: `npm run build && npm test`, 133 tests)

| Ticket | Commit | What exists |
|---|---|---|
| 01 Signed front door answers `describe` | `4afe33d` | `src/front-door.ts`: Hono + MCP SDK web-standard Streamable HTTP transport, stateless, JSON responses at `/mcp`. Standard Webhooks verification on raw bytes (`src/signature.ts`), ±300 s window, `webhook-id` rule of ADR 0005 (`src/webhook-id-guard.ts`, SQLite in `src/harness-store.ts`). `describe` in `src/mcp-server.ts` / `src/identity.ts`. Config `src/config.ts`, entry `src/main.ts`. |
| 02 Ticket decision under policy v1 | `8956e62` | `src/reference-desk/`: pure `decide()`, policy as data + `governingPolicy()`, integer-cents money, day counting, replies. Seam B tests in `test/reference-desk/`. |
| 04 New-product order through discovery | `bb8e8ce` | World client `src/world/world-client.ts` (fake: `test/fake-world.ts`); orders `src/orders/` (store, background pipeline, one ledger line per stage run); discovery `src/discovery/` (23 questions, mold); records `src/records.ts` under `records/`. |
| 05 Gate and first version live | `c123549` | See below. |

### Ticket 05, what is there now

- **Stages for a new-product order** (`src/orders/stages.ts`): `discover`, then the gate (`src/gate/gate-stages.ts`), each stage one ledger line:
  1. `build`: no build; refuses an unknown commit, an empty `HARNESS_REPO_URL`, or a source mismatch.
  2. `test-decisions`
  3. `test-practice-reset`
  4. `test-practice-smoke`
  5. `deploy-health`
  6. `deploy-release`: sets the live pointer, then calls `mark_build_complete`; on failure it takes the pointer back.
- **Source mismatch** (`src/config.ts`, `checkSource`): HEAD has moved since the harness started, there are uncommitted changes (`records/` excluded), or HEAD is not on `@{upstream}`. **A real release is refused until `main` is pushed (ticket 03).** Run `npm run build` from that clean commit before `npm start`: the desk runs from the gitignored `dist/`.
- **Reference desk program** `src/reference-desk/main.ts` (interim scaffolding):
  - `check` runs the decision tests in `decision-examples.ts` (E1–E10, post-change E1 and E3).
  - `serve --product --version --store` listens on a free `127.0.0.1` port and prints `{"ready":true,"port":N}`. It answers `GET /health` and exits when its stdin closes or on SIGTERM. It has **no `/deliver` yet: that is 06.**
- **Product store** `src/reference-desk/product-store.ts`: `products/<product_id>.db` beside the harness store, one per product, shared by its versions. It only records which versions opened it so far; claims, decisions, approvals and jobs arrive with 06–09.
- **Versions** `src/versions/version-store.ts` (versions `v1`, `v2`, … and the live pointer per product, in the harness store) and `src/versions/desk-processes.ts` (one child process per version, health checks, stop). The front door stops all desks on close and starts each live version again on the next start (noted in ADR 0002). `FrontDoor.liveVersion(productId)` gives `{version, url}`, for 06's routing.
- **FrontDoorOptions** gained `checkSource`, `deskCommand`, `productsDir?` and `healthWaitMs?`.
- **Fake world** (`test/fake-world.ts`) now also offers:
  - `practice_reset`, `payments_find_orders`, `payments_get_order` and `teamchat_post` (with idempotency-key behaviour);
  - `callsTo(tool)`;
  - options `failing`, `ignoresIdempotencyKeys`, `postsWithoutIds` and `flatReleaseRecord`.
- **Seam A test helpers:**
  - `TEST_DESK_COMMAND` in `test/seam-a.ts` runs the desk from TS source via `test/ts-resolve-hook.mjs`.
  - `test/broken-desk.mjs` fails a chosen gate stage.
  - Tests are in `test/gate.test.ts`.

Assumptions to confirm are listed in each ticket's `## Comments` (01, 02, 04, 05). The ones most likely to bite against the real Sim Hours:
- world auth as a bearer token;
- `ask_person`'s answer read from an `answer` field;
- refusal shapes (401/-32001, 409/-32002);
- the practice smoke test's tool arguments (`payments_find_orders({})`, `teamchat_post({channel, text, idempotency_key})`, and a post id in its answer; with no post id the gate fails closed);
- the `mark_build_complete` arguments, which follow the world's schema.

The real `connectMcpWorld` has no test of its own; the contract check is its first.

## Tutor answers (2026-12-15), not yet folded into the spec or tickets

- **Tool names:** `view` and `ask_person` are current (not `world_brief` / `world_ask` / `world_clock`). `view` gives the brief and the people. Every tool's argument schema comes from the world's `tools/list`.
- **Tickets** arrive at `deliver` with an id; read the full ticket with it (affects 06).
- **Approval decisions reach the app as signed webhooks**, not as `deliver` calls. This contradicts the spec, glossary and ticket 08 as written. Open question to the tutor: which URL receives them, and which secret signs them.
- **Retry rules and what counts as routine** are to be found out from the client's people, not fixed (affects 09).
- **Hold off building** the $8 label handling, the exchange and replacement steps, and the holiday window: the brief's worked example will be updated before the scenario opens. These already exist in `decide()` (02) and the gate's decision tests (05) as guesses; update `decision-examples.ts` and `decide()` together when the update lands.
- **No model in the run:** Sim Hours gives no model in the Halden Trail or Friday runs, so use our own key. Cost isn't scored.
- **Fallback allowed:** a model answering each delivery is acceptable for Wednesday.
- **Scenario status:** the scenario is not open yet.

## Next

1. **Fold the tutor answers into the spec, glossary and tickets 06, 08, 09 and 10** (agent).
2. **Ticket 03: register in Sim Hours** (human, the developer). Do it now: it unblocks real releases and tests the guessed contract shapes.
   - `gh repo create` (private) and push `main`; put the URL in `.env` as `HARNESS_REPO_URL`.
   - ngrok with the free static domain: `ngrok http --url=https://<static-domain> 8787`. There is no domain of our own, so no named Cloudflare tunnel. Full steps and checks are in ticket 03's Comments.
   - Register a "Harness (Factory contract v1)" with `https://<static-domain>/mcp`; put the secret in `.env` as `SIMHOURS_WEBHOOK_SECRET` (see `.env.example`).
   - `npm run build && npm start`; check that registration's `describe` succeeds. Run the contract-check scenario once it is announced.
3. **Build the parts the brief update won't change:**
   - 06: exactly-once routing to the live version, reading the ticket by id;
   - 07: model ticket reading on our own key, and the kill switch;
   - 11: the change order switched live;
   - 09: the outage and pending jobs.

   **Hold** 10 and the approval webhook entry point of 08 until the updated brief and contract are posted. 08's duplicate-safe approval handling in the product store can be built now.
4. 12 (the run) needs 03.

## How work is done here

- `/mattpocock-skills:implement <ticket path>`: TDD in vertical slices at the spec's agreed seams (Seam A: signed MCP calls against the running front door with the fake world; Seam B: `decide()`), typecheck often, full suite at the end, two-axis `code-review` (standards + spec sub-agents), fix real findings test-first, tick the ticket's checklist and add `## Comments`, commit to `main`.
- Use the glossary's words (`GLOSSARY.md`; e.g. the test latch is not called "gate", a gate stage is not a "step"); flag ADR departures in the ADR itself.
- Stack: Node 24, TypeScript 7 (`tsc`), vitest 5, `@modelcontextprotocol/sdk` 1.32, `standardwebhooks`, Hono 5, `node:sqlite`, zod 4. `tsconfig.json` is strict with `exactOptionalPropertyTypes`. MCP tool answers must be type aliases (not interfaces) to fit `structuredContent`.
- Tests that start the desk spawn `node` on the TS sources; the full suite takes about 1.5 minutes.
