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

Registered harnesses/models and credits: to be written.
