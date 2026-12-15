# 05: Gate and first version live

**What to build:** After discovery, the harness gates the reference desk and brings its first version live: the desk runs as its own child process with a health endpoint, the gate runs the decision tests, resets and smoke-tests the practice services, and checks health; on success the live pointer is set and `mark_build_complete` is sent with an honest release record; on failure the order ends `failed`. See spec stories 11, 19–23 and ADRs 0001, 0002.

**Blocked by:** 02 (Ticket decision under policy v1), 04 (New-product order through discovery)

**Status:** done

- [x] The reference desk is a separate program, clearly labelled as interim scaffolding, started by the harness as one child process per version on its own local port with a health endpoint.
- [x] One product store per product, shared by every version of that product.
- [x] The gate runs the desk's decision tests, `practice_reset`, a practice smoke test (read an order, post to team chat, confirm a repeated idempotency key is not acted on twice) and the health check; each is a ledger stage.
- [x] On a passing gate the product's live pointer names the new version and `mark_build_complete` is sent with product, version, harness repository URL, harness commit and notes saying it is the interim reference desk, not a harness-built product.
- [x] Any failing gate step leaves the order `failed` with a note, and nothing is marked complete.
- [x] Seam A tests cover the passing path and a failing gate.

## Comments

**2026-12-15, implemented.**

Where it lives:
- Desk program `src/reference-desk/main.ts` (`check` / `serve`), with decision tests as data in `decision-examples.ts` and the product store in `product-store.ts`.
- Versions and the live pointer: `src/versions/version-store.ts`. Child processes: `src/versions/desk-processes.ts`.
- Gate stages: `src/gate/gate-stages.ts`, wired in `src/orders/stages.ts` and `src/front-door.ts`.
- Source check (`checkSource`) and desk command: `src/config.ts`.
- Tests: `test/gate.test.ts` (Seam A: passing path, flat release shape, ledger, practice calls, port and store, restart, and 10 failing cases) and `test/reference-desk/decision-examples.test.ts`.
- Test helpers: `test/broken-desk.mjs`. `test/ts-resolve-hook.mjs` lets the child `node` run the TS sources.

How it works:
- **Stages after discover** (one ledger line each):
  1. `build` (state building). No build; refuses an unknown commit, an empty `HARNESS_REPO_URL`, or a source mismatch.
  2. `test-decisions`. Runs `main.js check` in its own process: E1–E10 plus post-change E1 and E3.
  3. `test-practice-reset`.
  4. `test-practice-smoke`.
  5. `deploy-health`. Starts `v<n>` and waits up to 10 s for `/health`.
  6. `deploy-release`. Sets the live pointer, then calls `mark_build_complete`. If that fails, the pointer goes back and the desk stops.
- **Source mismatch** (`src/config.ts`): any of
  - HEAD differs from the commit the harness started from;
  - uncommitted changes (`records/` excluded, since the run writes it);
  - HEAD not on `@{upstream}`.

  So **a release is refused until `main` is pushed to the remote (ticket 03)**.
- **Desk process:**
  - One per version on `127.0.0.1:<free port>`. It prints `{"ready":true,"port":N}` and exits when its stdin closes (no orphans if the harness dies) or on SIGTERM.
  - The harness stops all desks on close and starts each live version again on the next start (noted in ADR 0002).
  - Product store: `products/<product_id>.db` beside the harness store. It only records which versions opened it; claims, decisions, approvals and jobs come with 06–09.
- `FrontDoor.liveVersion(productId)` gives the live version and its local URL. Tests use it now; 06's routing can use it.
- After a crash between setting the pointer and `mark_build_complete`, the resumed gate takes the pointer back at its start. This has no test, since a crash can't be reproduced through Seam A.

Assumptions to confirm against the real Sim Hours (contract check):
- **Practice smoke tool calls are guesses:**
  - `payments_find_orders({})`, then the first `order_id` found anywhere in the answer, then `payments_get_order({order_id})`.
  - `teamchat_post({channel: "#refund-approvals", text, idempotency_key})` twice with the same key. Passes only if both answers carry the same post id (`message_id` / `post_id` / `id`). With no id it **fails closed** ("could not tell").
  - If the real argument names differ, the gate fails at `test-practice-smoke` with the world's error. Fix it here.
- **`mark_build_complete` arguments follow the world's `tools/list` schema:** a `release` object when the schema has one, else the brief's top-level fields. `order_id` is added when the schema has it. No idempotency key: none is in the contract.

Known limits:
- A crash after a successful `mark_build_complete` but before the order is stored `live` would send it again on resume. The window is a few synchronous lines.
- A `mark_build_complete` that times out after Sim Hours accepted it is treated as failed (pointer withdrawn).
- `npm start` runs `dist/`, which is gitignored. Run `npm run build` from the clean, pushed commit before starting, or the desk may not match the commit named.
- `test-decisions` runs the harness's own desk command. Ticket 11 must point it at the new version's code once versions differ in policy.
