# 11: Halden Trail dry run, and its product repository

**What to build:** Run the new pipeline on Halden Trail without Sim Hours: the saved conversation from graded run `01a27fd9` is replayed into the mold writer, the build makes `<org>/halden-trail`, the examiner's checks are compared with the reference desk (oracle), and the gate releases. If Halden Trail can still be run (spec open question 6), a real run follows. See spec story 45.

**Blocked by:** 09 (Deploy a built version)

**Status:** ready-for-agent

- [ ] Product repository holds the mold, code, issues and commits; each release commit matches a ledger line.
- [ ] Disagreements between the generated checks and the reference desk are listed, and either fixed or explained.
- [ ] `RELEASES.md` names the run it was made in, or says it was a dry run outside Sim Hours.
