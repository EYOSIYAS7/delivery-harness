# 09: Help-desk outage: deferred work and pending jobs

**What to build:** When the help desk answers 503, the desk retries with backoff for about 60 s; if it still fails, it answers the delivery `deferred` and keeps the remaining work as a pending job in the product store, which whichever version is live finishes later, exactly once. See spec stories 57–58.

**Blocked by:** 06 (Routine tickets delivered end to end, exactly once)

**Status:** ready-for-agent

- [ ] Failing world calls are retried with backoff for up to ~60 s per delivery, within the 120 s deadline.
- [ ] After that the delivery is answered `deferred` and the remaining steps are stored as a pending job, not held in memory.
- [ ] Pending jobs are picked up and finished by the live version when the world recovers; each side effect happens exactly once thanks to the idempotency keys.
- [ ] A pending job finishes under its ticket's governing policy.
- [ ] Seam A tests cover a short outage (absorbed by retries) and a long one (deferred, then completed exactly once).
