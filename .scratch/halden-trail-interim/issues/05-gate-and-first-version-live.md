# 05: Gate and first version live

**What to build:** After discovery, the harness gates the reference desk and brings its first version live: the desk runs as its own child process with a health endpoint, the gate runs the decision tests, resets and smoke-tests the practice services, and checks health; on success the live pointer is set and `mark_build_complete` is sent with an honest release record; on failure the order ends `failed`. See spec stories 11, 19–23 and ADRs 0001, 0002.

**Blocked by:** 02 (Ticket decision under policy v1), 04 (New-product order through discovery)

**Status:** ready-for-agent

- [ ] The reference desk is a separate program, clearly labelled as interim scaffolding, started by the harness as one child process per version on its own local port with a health endpoint.
- [ ] One product store per product, shared by every version of that product.
- [ ] The gate runs the desk's decision tests, `practice_reset`, a practice smoke test (read an order, post to team chat, confirm a repeated idempotency key is not acted on twice) and the health check; each is a ledger stage.
- [ ] On a passing gate the product's live pointer names the new version and `mark_build_complete` is sent with product, version, harness repository URL, harness commit and notes saying it is the interim reference desk, not a harness-built product.
- [ ] Any failing gate step leaves the order `failed` with a note, and nothing is marked complete.
- [ ] Seam A tests cover the passing path and a failing gate.
