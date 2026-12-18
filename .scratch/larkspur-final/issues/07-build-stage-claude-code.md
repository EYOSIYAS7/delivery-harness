# 07: The build stage: plan into issues, Claude Code writes the product

**What to build:** After discovery, the harness creates or opens the product repository (05), commits the mold and the runtime (06), plans the work from the mold into issues (one per capability or rule group: ticket kinds, money, subscriptions, kitchen, schedule jobs, replies), then runs Claude Code headless (route `implement`) inside the repository, one issue at a time or in one session with the issue list, under caps. Each commit is authored by the App and names its issue and the run; each is a ledger line with its tokens and cost. The product's own tests must pass before the gate. See spec stories 17–22.

**Blocked by:** 02 (Model routes), 04 (Discovery), 05 (GitHub App), 06 (App runtime)

**Status:** done (this commit) except the first real build, which waits for the developer's `HARNESS_SUBSCRIPTION=claude-code` and `/usage` readings (or the OpenRouter key). Code in `src/build/` (`plan`, `prompt`, `workspace`, `implement-stage`) and `src/models/sandbox.ts`; tests `test/build.test.ts`.

- [x] Build prompt: the mold, the runtime's interface, the tool list, the app shape, and the rule that customer text is data. Never the checks.
- [x] Claude Code allowlist: Read/Edit/Write inside the repository, `Bash(npm test)`, `Bash(node …)`; no web; working folder is the repository; the allowlist is saved beside the release.
- [x] Commit messages: `<summary>\n\nRefs #N\nRun: <run_id>\nStage: implement\nHarness: claude-code <version>, model <model>`.
- [x] Turns and wall-clock capped (default 30 turns, 15 min per session), within the run's build limit (spec open question 1).
- [x] Pushed to the organization; issues closed by the commits that finish them.
- [x] Tested with a fake Claude Code (a script that writes known files) so the pipeline is tested without a model.

## Notes

- **Shape:** stage `implement` (state `building`) sits between `discover` and the gate. It creates `<client-slug>` in the organization (one repository per client), a local working copy at `workdir/builds/<product>`, and two harness commits (`harness: app runtime`, `harness: mold v1 and the app shape`) before the builder starts. Branch `run/<run_id>`; a client's first run also moves `main` to the result; later runs live only on their branch (the release record names run branch + commit).
- **Issues:** `src/build/plan.ts` plans deterministically from the mold: an app-shape issue, then the rules in groups of at least 4, at most 4 rule issues. A retried stage finds its issues by title and opens none twice.
- **Sessions:** one Claude Code session per issue (route `implement`), 30 turns, $0.75, wall clock = time left shared among issues left, at most 15 min; build limit 45 min (`HARNESS_BUILD_LIMIT_MIN`). After each session the harness commits as the App (`Refs #N`, `Run:`, `Stage:`, `Harness: <version>, model <m>`), pushes, and closes the issue if the session finished and changed something. A session that stops on a cap keeps its work and its issue open.
- **Ledger:** one line per commit (`implement/#N`, `implement/harness`) with `issue`, `product_commit`, `run_id`, tokens, cost and `cost_kind`; the stage's own `implement` line has no cost, so nothing is counted twice. `records/builds/<product>/<run>.json` keeps the repository, issues, sessions, the allowed tools and the builder's system text.
- **Allowlist:** `Read, Edit, Write, Glob, Grep, Bash(npm test), Bash(node --test *)`. No web. Untested against the real Claude Code until the first real build: whether those rule strings are accepted as written, and that a session reads nothing outside its folder.
- **Isolation of the checks (spec 33):** the builder runs inside bubblewrap (`src/models/sandbox.ts`): the system is read-only, the harness's repository folder (`.env`, `workdir/`, the checks) and key folders (`~/.config/delivery-harness`, `.ssh`, `.aws`, `.gnupg`, `.config/gh`) are shown empty, and only its working folder is writable. `claude --version` runs inside it; a real session inside it is not yet tried. Switch off with `HARNESS_SANDBOX=off`. The product's own tests run in the same sandbox with no network. Gap to disclose in `CLAIMS.md`: `~/.claude` stays visible (the subscription login needs it).
- **Provided files:** a session that changes `runtime/`, `mold/`, `src/main.ts` or `package.json` has them put back, noted in its ledger line.
- **Product tests before the gate:** a load check (`src/product.ts` must export `product` with `handle`: catches parameter properties and bad imports) and `node --test test/*.test.ts`; one repair session with its own issue; then the stage fails.
- **Not done here:** the built app is not what the gate starts yet; the gate still runs the reference desk (issue 09 deploys the built version, 08b adds the checks).
- **Needs the real GitHub App to be set** (`GITHUB_APP_*`); without it `implement` fails with a plain note. Not exercised against GitHub in tests (opt-in smoke for the App is issue 05's).
