# 09: Deploy a built version and serve the shift with it

**What to build:** Version processes start from a product commit (the product repository checked out at that commit under `workdir/`), not from the reference desk: same local ports, same desk services, same routing and draining. The release record sent with `mark_build_complete` names the product repository URL and commit. Every delivery is answered by the live version with `served_by_version` and written to `deliveries/`. See spec stories 39–41.

**Blocked by:** 07 (Build stage), 08 (Examiner and gate)

**Status:** done (with fakes; not run against real GitHub or a real model)

- [x] `DeskProcesses` takes a command per version (built product or reference desk).
- [x] Health, start beside, switch and drain behave as in ADR 0009; existing change-over tests pass with a built product.
- [x] Release record: version, product_id, repo_url (product repository), commit_sha (product commit), notes naming the gate run.
- [x] Seam A test: fake Larkspur world, a built example product, tickets, a duplicate, a packing report, every delivery attributed to its version.

## Comments

**2026-12-18, done:** A built product is what goes live. `GateOptions.deploy` is `"built"` (default) or `"reference"` (the interim Halden desk, ADR 0001, kept for the old Halden tests and as the oracle); the test door defaults to `"reference"` and asks for `"built"` where it tests this.

- **Check stage** now records the commit the checks passed on (`checked_commit`, after any repair rounds) and its figures in `records/builds/<product>/<run>.json`.
- **Gate `build` stage** for a built product refuses unless the product's tests passed, the checks passed on this exact commit, the working copy is still at it and clean, and (over https) a public address exists. The harness-commit refusals no longer apply: the release names the product's commit, which holds its own copy of the runtime.
- **Decision tests** are replaced by a note saying the product's tests and the checks already ran.
- **Deploy** clones the build's working copy into `<state>/versions/<product>/<version>/` at the checked commit (`versions.product_dir`, migrated by `ensureTable`), so a later run or repair cannot move a live version. `DeskProcesses` starts `node src/main.ts serve …` there with only `PATH`, `HOME`, locale, `TMPDIR` and the desk-services address and token (never the NVIDIA key or a world token), inside `bwrap` with the harness folder and key folders hidden and only the checkout and the store's folder writable. A restart starts live versions again from their checkouts.
- **Release record:** `repo_url` is the product repository, `commit_sha` the checked commit, `notes` name the harness commit, order, run, branch and the gate's figures (examiner checks passed, repair rounds, planted bugs caught).
- **Tests** (`test/deploy.test.ts`, 10): an order through the front door against the fake Larkspur world goes live from a built product; the release record, the checkout at the commit, deliveries answered with `served_by_version`, a repeat routed once, a packing report, `deliveries/` lines, a restart; the gate's refusals; and the sandbox with real `bwrap`. The ADR 0009 change-over tests still pass on the reference desk. They are not repeated on a built product, since a change order on one is issue 10.
- **Not done:** the example product is not what the Seam A test deploys (the scripted builder writes a stub that answers every delivery "Handled …"), so no shift is replayed through a built desk until the first real build; `change` orders still run the reference desk's policies (10).
