# 14: Small fixes from the interim

**What to build:** Jitter on retries (Session 2 slides: clients that failed together should not retry together), and TK-125, the interim's one miss (run `01a27fd9`), understood and written up for the interview; fixed if the fix carries over to the runtime.

**Blocked by:** none (jitter lands in 06 if 06 is first)

**Status:** ready-for-agent

- [ ] Random jitter on the 1/2/4 s retries and on background retries; tests use a fixed random source.
- [ ] TK-125: cause from the debrief, the harness change that would prevent it, why it works.
