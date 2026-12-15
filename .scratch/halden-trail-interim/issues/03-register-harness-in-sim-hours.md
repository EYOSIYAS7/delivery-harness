# 03: Register the harness in Sim Hours

**What to build:** The harness is reachable from Sim Hours at a stable https hostname and registered as a Harness (Factory contract v1), with its repository on GitHub. These are steps only the developer can take (accounts, credentials, dashboards); `/wizard` can script them. See spec Further Notes.

**Blocked by:** 01 (Signed front door answers `describe`)

**Status:** ready-for-human

- [ ] `gh` installed and logged in; a private GitHub repository created for the harness and set as its remote; first commit pushed.
- [ ] `ngrok` installed with its authtoken (kept in `~/.config/ngrok/`, outside the repository); the free static domain claimed; `ngrok http --url=https://<static-domain> 8787` routes it to the local front door, and the same address answers after ngrok restarts.
- [ ] Harness registered under My agents as a Harness (Factory contract v1) with that hostname; Sim Hours' `describe` check passes.
- [ ] The `whsec_` registration secret stored in `.env` only (git-ignored), never committed, logged or pasted into a prompt.
- [ ] Where the ngrok config and secret live is noted for later tickets (not the secret itself).

## Comments

**2026-12-15, ngrok instead of a named Cloudflare tunnel.** The developer has no domain, and a named Cloudflare tunnel needs one on Cloudflare DNS. A quick tunnel (`*.trycloudflare.com`) gets a new address on every restart, and Sim Hours stores the address at registration, so it won't do. ngrok's free plan gives one permanent static domain (`*.ngrok-free.app`). It needs no harness code change, and ngrok passes the raw body through unchanged, so signatures still verify. Backup if ngrok gives trouble: Tailscale Funnel (`<machine>.<tailnet>.ts.net`). The Relay transport would need new code, since its protocol isn't documented.

Steps:
1. Sign up at ngrok.com (free). Install the agent, e.g. `sudo snap install ngrok`.
2. `ngrok config add-authtoken <token>`.
3. In the ngrok dashboard, under **Domains**, claim the free static domain.
4. `npm run build && npm start` (front door on 8787).
5. `ngrok http --url=https://<static-domain> 8787`.
6. Check before registering:
   - `curl -i -X POST https://<static-domain>/mcp` must answer **401** with `-32001 Unauthorized: invalid webhook signature`. That shows the tunnel reaches the front door and the signature check works.
   - Restart ngrok and run it again: same address, same answer.
7. Register `https://<static-domain>/mcp`. Put the `whsec_` secret in `.env` as `SIMHOURS_WEBHOOK_SECRET`, restart the harness, and confirm Sim Hours' `describe` check passes.

Watch:
- **Usage:** the free plan has a monthly request and bandwidth cap. A run is a few hundred requests; check usage in the dashboard before the real runs.
- **Browser warning page:** ngrok's free plan shows one to browsers only. Sim Hours calls from a program, so it is not affected.
- **During a run:** keep the laptop awake with the harness and ngrok running throughout.


**2026-12-15, ngrok unreachable from Sim Hours; Relay instead (ADR 0006).** Registered `delivery-harness-em` (HTTPS, `https://voyage-customs-sash.ngrok-free.dev/mcp`); Check health gave `endpoint_unreachable` twice with no HTTP status, and ngrok's request log showed no request from Sim Hours, while outside calls through the same address reached the front door. Repository: `https://github.com/EYOSIYAS7/delivery-harness` (public). Next: a second endpoint with Transport: Relay, its `swrelay.v1.…` key in `.env` as `SIMHOURS_RELAY_KEY` (typed by the developer, never in a prompt), restart, Check health.
