# Handoff: Halden Trail interim (2026-12-15)

Deadline: **Wed 2026-12-16 20:00 UTC**, the marked Halden Trail run in Sim Hours.
Spec: `spec.md` in this folder. Tickets: `issues/NN-*.md` (status and blockers at the top of each).

## Done (on `main`, all tests green: `npm run build && npm test`, 99 tests)

| Ticket | Commit | What exists |
|---|---|---|
| 01 Signed front door answers `describe` | `4afe33d` | `src/front-door.ts`: Hono + MCP SDK web-standard Streamable HTTP transport, stateless, JSON responses at `/mcp`. Standard Webhooks verification on raw bytes (`src/signature.ts`), ±300 s window, `webhook-id` rule of ADR 0005 with SQLite records (`src/webhook-id-guard.ts`, `src/harness-store.ts`). `describe` in `src/mcp-server.ts` / `src/identity.ts`. Env config in `src/config.ts`, entry `src/main.ts`. Seam A harness `test/seam-a.ts`, tests `test/front-door.test.ts`. |
| 02 Ticket decision under policy v1 | `8956e62` | `src/reference-desk/`: pure `decide()` (`decide.ts`), policy as data + `governingPolicy()` (`policy.ts`), integer-cents helpers (`money.ts`), day counting (`days.ts`), replies (`reply.ts`). Seam B tests in `test/reference-desk/` (E1–E10, post-change E1/E3 with v2 written as data, clause edges). |

Each ticket's `## Comments` section lists the defaults and assumptions taken. The ones to confirm:
- `describe`: `harnesses`/`models` are string arrays. Refusals: 401 + JSON-RPC -32001 (signature/timestamp), 409 + -32002 (reused `webhook-id`, different body). The real contract schemas are not published yet.
- Decision defaults to ask personas in discovery (ticket 04): Denver calendar for day counting (Sam); "more than 3 returns" excludes the current ticket (Rosa); wrong item → replacement first, held to day 60, not to final sale (Ivy); approval flagged on credit offers above the limit (Tomás); label fee deducted from the refund (Sam/Tomás).
- ADR 0005 got a Consequences section: a call cut off by a crash or error is performed again on retry, so later tools must be idempotent on `order_id` / `request_id` / world idempotency keys.

## Next

1. **Ticket 04: new-product order through discovery** (agent, unblocked). Builds on the front door: `submit_order` (answer within 10 s, work in background, same `order_id` = one order), `order_status`, the world client (single MCP client adapter, reads tool schemas from `tools/list`), fixed discovery questions to rosa/tomas/ivy/sam appended to a conversation file, the mold. Add the decision defaults above to the question list. Test via Seam A with an in-memory fake world.
2. Then **05: gate and first version live** (needs 02 + 04), then 06 → 07/08/09/10 → 11 → 12.
3. **Ticket 03: register in Sim Hours** (human, the developer). Blocks only 12, but do it early: it tests ticket 01 against the real Sim Hours and yields the `whsec_` secret.
   - `gh repo create` (private) and push `main`; put the URL in `.env` as `HARNESS_REPO_URL`.
   - `cloudflared` named tunnel → `localhost:8787`.
   - Register a "Harness (Factory contract v1)" with `https://<tunnel-host>/mcp`; put the secret in `.env` as `SIMHOURS_WEBHOOK_SECRET` (see `.env.example`).
   - Run `npm run build && npm start` and check registration's `describe` succeeds.

## How work is done here

- `/mattpocock-skills:implement <ticket path>`: TDD in vertical slices at the spec's agreed seams (Seam A: signed MCP calls against the running front door; Seam B: `decide()`), typecheck often, full suite at the end, two-axis `code-review` (standards + spec sub-agents), fix real findings test-first, tick the ticket's checklist and add `## Comments`, commit to `main`.
- Use the glossary's words (`GLOSSARY.md`); flag ADR departures in the ADR itself.
- Stack: Node 24, TypeScript 7 (`tsc`), vitest 5, `@modelcontextprotocol/sdk` 1.32, `standardwebhooks`, Hono 5, `node:sqlite`, zod 4. `tsconfig.json` is strict with `exactOptionalPropertyTypes`.
