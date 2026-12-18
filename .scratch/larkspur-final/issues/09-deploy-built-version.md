# 09: Deploy a built version and serve the shift with it

**What to build:** Version processes start from a product commit (the product repository checked out at that commit under `workdir/`), not from the reference desk: same local ports, same desk services, same routing and draining. The release record sent with `mark_build_complete` names the product repository URL and commit. Every delivery is answered by the live version with `served_by_version` and written to `deliveries/`. See spec stories 39–41.

**Blocked by:** 07 (Build stage), 08 (Examiner and gate)

**Status:** ready-for-agent

- [ ] `DeskProcesses` takes a command per version (built product or reference desk).
- [ ] Health, start beside, switch and drain behave as in ADR 0009; existing change-over tests pass with a built product.
- [ ] Release record: version, product_id, repo_url (product repository), commit_sha (product commit), notes naming the gate run.
- [ ] Seam A test: fake Larkspur world, a built example product, tickets, a duplicate, a packing report, every delivery attributed to its version.
