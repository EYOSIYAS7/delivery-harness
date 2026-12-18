# 05: The harness's GitHub App, and a product repository per product

**What to build:** The harness acts on GitHub as its own GitHub App installed on an organization: it signs a short-lived JWT with the app's private key (Node crypto), exchanges it for an installation token (refreshed before its hour runs out), creates `<org>/<client-slug>` if missing, opens issues, and pushes over https with the token, commits authored by the app's bot identity. A personal-token mode (option D, machine account) uses the same code with a different sign-in. See spec story 16.

**Blocked by:** the developer's setup (organization, App with Administration, Contents and Issues read & write, installed on the organization; `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `GITHUB_ORG` in `.env`)

**Status:** needs-info (waiting on the setup)

- [ ] Token never written to git config, a remote URL on disk, a log or the ledger.
- [ ] Create repo (idempotent), create issue, close issue, push branch and tags.
- [ ] Unit tests against a fake GitHub API; one opt-in smoke test creating and deleting a scratch repo.
- [ ] `README.md` names the App and the organization.
