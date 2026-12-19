# 12: Scouting run and graded Larkspur Pantry runs

**What to build:** Nothing in code: the procedure. Attempt 1 is a scouting run once discovery (04) and a build that deploys (09) work; it saves the real tool shapes, payloads, people's answers and the debrief. Each graded attempt after it: read the debrief, fix the misses in the harness (never by hand in the product), rebuild, run again. Only the best of the 5 counts. See spec story 46.

**Blocked by:** 04 (Discovery), 09 (Deploy a built version)

**Status:** ready-for-human (the developer starts every run; the harness is restarted only between runs, after commit and push)

- [ ] `endpoint_run_start(agent_id 2998b627-2ed8-43d9-85b4-716836f15563, scenario_id "larkspur-pantry", assignment_id 5cd91845-9397-470c-8821-df54c97ca6e7, idempotency_key "larkspur-graded-N")`, only when the developer says go.
- [ ] After each run: debrief saved, misses listed by delivery id with their cause and the harness change that fixes them (for the Parrot interview and `CLAIMS.md`).
- [ ] The developer marks the run to submit in Sim Hours.

## 12a contract-check log (practice, no graded attempt)

| Attempt | Run | Reached | Cause and fix |
|---|---|---|---|
| 1 | `01a289e6…` | no order | Sim Hours relay outage; ended |
| 2 | `01a28a00…` | discovery failed | real `view` shape; fixed in `d70822d` |
| 3 | `01a28a0c…` | implement failed | bwrap needs absolute folders; fixed in `e55fc57` |
| 4 | `01a28a1e…` | discovery ✅ (17 questions, 6 rules, $0.025), build ✅ (3 Claude Code sessions on OpenRouter Haiku, $0.074, pushed `c54bc29`), **examiner failed** | Nemotron wrote malformed JSON and the router only fell back on thrown errors. Now `ModelRouter.chat` takes an `accept` check: a refused reply is booked and the next route (OpenRouter Haiku) answers; the examiner refuses JSON that does not parse into its case shape. |
| 5 | `01a28a43…` | no order | Sim Hours never sent `submit_order` (start stayed pending; the harness got health checks only); ended, no cost |
| 6 | `01a28a59…` | failed 10 s after the order, before discovery: "fetch failed" | One network failure while opening the world's MCP session ended the order. The harness now connects through `retryConnect` (tries again after 1, 3, 9 s on network errors, timeouts, 5xx and 429; never on 401/403/404). |
| 7 | `01a28a5e…` | discovery's first question | The run was ended on the Sim Hours page 80 s in (meant for attempt 6); later questions got `run_ended`. No harness fault. |
| 8 | `01a28a60…` | never connected: "MCP error -32001: Request timed out" after 4 tries (4 min) | Sim Hours' world door hung on authenticated requests: an `initialize` with the run's factory token got no answer in 70 s, while unauthenticated requests got 401 in under 1 s. Their side; ended. `retryConnect` worked as designed. |
| 9 | `01a28d05…` | discovery ✅ (23 questions, 8 rules, $0.033, 8.7 min); **implement failed** 34 s in: "fetch failed" | The world door was healthy again (probe 200 in 0.5 s). One network error on a GitHub API call ended the order: `GitHubApp` had no retry. Now its calls and pushes try again after 1, 3, 9 s on network errors, timeouts, 5xx and 429 (never another 4xx); a creating POST is not repeated alone, the whole look-up-then-create is, so a lost answer opens no second issue or repo. Ended by Claude. |
