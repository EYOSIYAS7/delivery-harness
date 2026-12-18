# 12: Scouting run and graded Larkspur Pantry runs

**What to build:** Nothing in code: the procedure. Attempt 1 is a scouting run once discovery (04) and a build that deploys (09) work; it saves the real tool shapes, payloads, people's answers and the debrief. Each graded attempt after it: read the debrief, fix the misses in the harness (never by hand in the product), rebuild, run again. Only the best of the 5 counts. See spec story 46.

**Blocked by:** 04 (Discovery), 09 (Deploy a built version)

**Status:** ready-for-human (the developer starts every run; the harness is restarted only between runs, after commit and push)

- [ ] `endpoint_run_start(agent_id 2998b627-2ed8-43d9-85b4-716836f15563, scenario_id "larkspur-pantry", assignment_id 5cd91845-9397-470c-8821-df54c97ca6e7, idempotency_key "larkspur-graded-N")`, only when the developer says go.
- [ ] After each run: debrief saved, misses listed by delivery id with their cause and the harness change that fixes them (for the Parrot interview and `CLAIMS.md`).
- [ ] The developer marks the run to submit in Sim Hours.
