# 07: The build stage: plan into issues, Claude Code writes the product

**What to build:** After discovery, the harness creates or opens the product repository (05), commits the mold and the runtime (06), plans the work from the mold into issues (one per capability or rule group: ticket kinds, money, subscriptions, kitchen, schedule jobs, replies), then runs Claude Code headless (route `implement`) inside the repository, one issue at a time or in one session with the issue list, under caps. Each commit is authored by the App and names its issue and the run; each is a ledger line with its tokens and cost. The product's own tests must pass before the gate. See spec stories 17–22.

**Blocked by:** 02 (Model routes), 04 (Discovery), 05 (GitHub App), 06 (App runtime)

**Status:** ready-for-agent

- [ ] Build prompt: the mold, the runtime's interface, the tool list, the app shape, and the rule that customer text is data. Never the checks.
- [ ] Claude Code allowlist: Read/Edit/Write inside the repository, `Bash(npm test)`, `Bash(node …)`; no web; working folder is the repository; the allowlist is saved beside the release.
- [ ] Commit messages: `<summary>\n\nRefs #N\nRun: <run_id>\nStage: implement\nHarness: claude-code <version>, model <model>`.
- [ ] Turns and wall-clock capped (default 30 turns, 15 min per session), within the run's build limit (spec open question 1).
- [ ] Pushed to the organization; issues closed by the commits that finish them.
- [ ] Tested with a fake Claude Code (a script that writes known files) so the pipeline is tested without a model.
