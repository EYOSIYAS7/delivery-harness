# 01: Signed front door answers `describe`

**What to build:** Sim Hours can reach the harness's front door, an MCP server over Streamable HTTP (stateless), and get a `describe` answer, and only correctly signed calls get through. This ticket also lays down the project scaffold (Node 24, TypeScript, test runner) and the Seam A test harness: a way to start the front door in tests and send it MCP calls signed exactly as Sim Hours signs them (Standard Webhooks). See spec stories 1–7 and ADR 0005.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] Project builds and tests run with one command each; type-checking is part of the build.
- [x] Inbound calls are verified as Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>` over `id.timestamp.rawBody`, keyed with the base64-decoded part of the `whsec_` secret) using the `standardwebhooks` library, on the raw body before any parsing.
- [x] A call with a missing or wrong signature is refused and reaches no tool.
- [x] A call whose timestamp is more than 300 s off the harness clock is refused.
- [x] A repeated `webhook-id` with a different body is refused; with the same body it performs nothing again and returns the stored result (ADR 0005); the `webhook-id` records survive a restart.
- [x] `describe` answers within 5 s with `contract_version` "1", `name`, `version`, `repo_url`, `harnesses`, `models`.
- [x] No bearer token is required on inbound calls; the secret is read from the environment and never logged.
- [x] Seam A tests cover each case above through signed MCP calls only.

## Comments

**2026-12-15, implemented.** Front door in `src/front-door.ts` (Hono + MCP SDK web-standard Streamable HTTP transport, stateless, JSON responses at `/mcp`); Seam A harness in `test/seam-a.ts`; tests in `test/front-door.test.ts`.

- Assumed shape: `harnesses` and `models` are arrays of strings (the contract's JSON schemas are not published yet). Revisit when the Factory contract lands.
- Refusals: bad or missing signature / stale timestamp → HTTP 401, JSON-RPC error -32001; repeated `webhook-id` with a different body → HTTP 409, -32002. Sim Hours' expected refusal shape is not published.
- The in-flight branch of ADR 0005 (a retry waiting on a running attempt) is implemented but `describe` answers too fast for the test to prove the wait; it gets a real test once `deliver` exists (ticket 06).
- A call cut off by a crash or a failure is performed again on retry; recorded in ADR 0005's Consequences.
