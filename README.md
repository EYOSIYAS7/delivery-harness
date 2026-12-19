# Delivery Harness

A delivery harness for TRP2 Week 2: takes a client's app request from Sim Hours (Factory contract v1),
runs discovery with the client's people, has agents build and check the app, deploys it, and serves its
live traffic, including change orders shipped while live.

## Running it

Requires Node 24.

```sh
npm install
npm run build   # type-checks src and tests, then compiles to dist/
npm test        # Seam A tests: signed MCP calls against a running front door
npm start       # starts the front door, reading .env if present
```

Copy `.env.example` to `.env` and set `SIMHOURS_SIGNING_SECRET` to the `whsec_` registration secret
Sim Hours showed once. `.env` is git-ignored; the secret is never logged.

The front door serves MCP over Streamable HTTP (stateless, JSON responses) at `/mcp`. Every call must
carry a valid Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`)
within 300 s of the harness clock; no bearer token is used. A repeated `webhook-id` with the same body is
answered from storage, with a different body it is refused (ADR 0005).

Since Dec 15 Sim Hours reaches the harness through the **Relay** (ADR 0006): set `SIMHOURS_RELAY_KEY` and
`SIMHOURS_RELAY_URL`, plus `OPENROUTER_API_KEY` (and optionally `HARNESS_SUBSCRIPTION=claude-code`) for the models and
`GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_ORG` for the harness's own GitHub
identity. `.env.example` lists every setting. Stop the harness when no run is open.

Useful while a run is open: `bash scripts/run-status.sh <run_id>` (order state and its ledger lines).
The write-ups are generated: `node scripts/releases.ts > RELEASES.md` and `node scripts/results.ts > RESULTS.md`.

## Documents

- `DESIGN.md`: how it works, where the checks live, how a change goes live.
- `CLAIMS.md`: each claim with its file, the known gaps, a note to a client.
- `RELEASES.md`, `RESULTS.md`: generated from `ledger/` and `deliveries/`.
- `docs/adr/`: decisions; `GLOSSARY.md`: terms.
- Records at the root: `conversations/` (discovery), `molds/`, `ledger/`, `deliveries/`, `policies/`, `webhooks/`,
  `world/` (world answers kept per run), `runs/builds/`, `runs/checks/` (the examiner's checks, outside every product repository).

## Registered harness and models

| What | Value |
|---|---|
| Sim Hours endpoint | `delivery-harness-em2` (Relay), agent `2998b627-2ed8-43d9-85b4-716836f15563`, Factory contract v1 |
| Builder | Claude Code 2.1.353, headless (`--bare`, tool allowlist, `--max-turns 30`, `--max-budget-usd`), inside `bwrap` |
| Models (Dec 19) | discovery, examiner, reader: OpenRouter `anthropic/claude-haiku-5.5` (reasoning off) → subscription Haiku; implement: Claude Code on OpenRouter Haiku 5.5 → subscription Haiku → Sonnet; change_edit: OpenRouter Haiku → subscription Haiku (`src/models/config.ts`) |
| Product repositories | GitHub organization `eyosiyas-factory`, created by the harness's GitHub App |
| Runtime | Node 24 (built-in `node:sqlite`, type stripping) |

## Credits

- Libraries: `@modelcontextprotocol/sdk` (MCP client and server), `hono` and `@hono/node-server` (HTTP),
  `standardwebhooks` (signatures), `zod` (schemas), `undici` (connect timeout), `vitest`, TypeScript.
- Course material: the Factory contract v1, the Sim Hours world descriptions and the Session 2 MCP-client slides
  (retries with jitter) shaped the transport and the world client.
- Code: written with Claude Code (68 of the 70 commits carry a `Co-Authored-By: Claude …` trailer).

**The developer's parts:** the decisions recorded in `docs/adr/` and in commit messages ("developer's decision": the
advisory gate, dropping Nemotron, the subscription as fallback and its 12% cap, the relay transport); registering the
Sim Hours endpoint and the GitHub App and holding their secrets; running and restarting the harness and saying go for
every graded run; reviewing each change and choosing which Larkspur run is final.
