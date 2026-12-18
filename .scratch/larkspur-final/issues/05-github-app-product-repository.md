# 05: The harness's GitHub App, and a product repository per product

**What to build:** The harness acts on GitHub as its own GitHub App installed on an organization: it signs a short-lived JWT with the app's private key (Node crypto), exchanges it for an installation token (refreshed before its hour runs out), creates `<org>/<client-slug>` if missing, opens issues, and pushes over https with the token, commits authored by the app's bot identity. A personal-token mode (option D, machine account) uses the same code with a different sign-in. See spec story 16.

**Blocked by:** the developer's setup (organization, App with Administration, Contents and Issues read & write, installed on the organization; `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_ORG` in `.env`)

**Status:** done (2026-12-18). Organization `eyosiyas-factory`, App `eyosiyas-delivery-harness`. Smoke test made https://github.com/eyosiyas-factory/harness-smoke: commit `29cdb41` and issue #1 both show `eyosiyas-delivery-harness[bot]` (type Bot) on GitHub's API. The personal-token mode was not needed and is not built.

- [x] Token never written to git config, a remote URL on disk, a log or the ledger.
- [x] Create repo (idempotent), create issue, close issue, push branch and tags.
- [x] Unit tests against a fake GitHub API; one opt-in smoke test creating a scratch repo (kept for the developer to check; `GITHUB_SMOKE_DELETE=1` deletes it).
- [ ] `README.md` names the App and the organization (in 13).
