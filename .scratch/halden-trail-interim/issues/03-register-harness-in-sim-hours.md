# 03: Register the harness in Sim Hours

**What to build:** The harness is reachable from Sim Hours at a stable https hostname and registered as a Harness (Factory contract v1), with its repository on GitHub. These are steps only the developer can take (accounts, credentials, dashboards); `/wizard` can script them. See spec Further Notes.

**Blocked by:** 01 (Signed front door answers `describe`)

**Status:** ready-for-human

- [ ] `gh` installed and logged in; a private GitHub repository created for the harness and set as its remote; first commit pushed.
- [ ] `cloudflared` installed; a named tunnel routes a stable https hostname to the local front door, and survives a restart.
- [ ] Harness registered under My agents as a Harness (Factory contract v1) with that hostname; Sim Hours' `describe` check passes.
- [ ] The `whsec_` registration secret stored in `.env` only (git-ignored), never committed, logged or pasted into a prompt.
- [ ] Where the tunnel config and secret live is noted for later tickets (not the secret itself).
