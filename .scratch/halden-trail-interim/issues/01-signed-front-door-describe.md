# 01: Signed front door answers `describe`

**What to build:** Sim Hours can reach the harness's front door, an MCP server over Streamable HTTP (stateless), and get a `describe` answer, and only correctly signed calls get through. This ticket also lays down the project scaffold (Node 24, TypeScript, test runner) and the Seam A test harness: a way to start the front door in tests and send it MCP calls signed exactly as Sim Hours signs them (Standard Webhooks). See spec stories 1–7 and ADR 0005.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Project builds and tests run with one command each; type-checking is part of the build.
- [ ] Inbound calls are verified as Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>` over `id.timestamp.rawBody`, keyed with the base64-decoded part of the `whsec_` secret) using the `standardwebhooks` library, on the raw body before any parsing.
- [ ] A call with a missing or wrong signature is refused and reaches no tool.
- [ ] A call whose timestamp is more than 300 s off the harness clock is refused.
- [ ] A repeated `webhook-id` with a different body is refused; with the same body it performs nothing again and returns the stored result (ADR 0005); the `webhook-id` records survive a restart.
- [ ] `describe` answers within 5 s with `contract_version` "1", `name`, `version`, `repo_url`, `harnesses`, `models`.
- [ ] No bearer token is required on inbound calls; the secret is read from the environment and never logged.
- [ ] Seam A tests cover each case above through signed MCP calls only.
