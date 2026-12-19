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
| 10 | `01a28d19…` | discovery ✅ (15 q, 7 rules, $0.017), build ✅ (3 sessions, $0.095, pushed `24e188f`), examiner ✅ wrote 16 cases (51 checks with variants), **check failed: 51 of 51** after 2 repairs | (a) Discovery put the harness's own tools (`deliver`, `submit_order`, `order_status`) in the mold as delivery kinds with no payload fields, so the builder and examiner invented different payloads; every check was deferred. Real kinds (Factory contract): `ticket.created` `{ticket_id, order_id}`, `schedule.<name>`; `approval.decided` is a webhook. Fixed: the mold's kinds start from the Factory contract (`src/discovery/contract-kinds.ts`, applied in `finishMold`): bare names and webhook events are dropped, `ticket.created` `{ticket_id, order_id}` always present, `schedule.<job>` when no job is named. The examiner refuses a case with an unknown kind or payload fields its kind does not carry, and is told the facts go in read-tool fixtures and free text is matched loosely. `checks-report.json` now keeps each check's failures and answers. (b) The relay log showed `UND_ERR_CONNECT_TIMEOUT`: ~1 in 15 connections to Sim Hours take ~19 s to open on this network; Node gives up at 10 s → `patientConnections(30 s)` in `src/network.ts`. Ended by Claude. |
| 11 | `01a28d3a…` | **discovery failed** 23 s in: no answers | `view` failed once (error text not kept: the opening's gaps were reported only on success), so discovery had no brief and no people and asked a made-up "client" (`persona_unknown` twice). Now `view` is tried again after 1, 3, 9 s, and with nobody to ask discovery fails at once naming what could not be read. Ended by Claude. |
| 12 | `01a28d41…` | view ✅ (retry fix held), discovery asked 24 questions, **mold refused** | Nobody in the contract check names a currency; the model wrote `""` twice and the schema refused it. Now a blank currency becomes `XXX` (ISO 4217: no currency) with a note in `money.note` (discovery and change molds). Ended by Claude. |
| 13 | `01a28d56…` | order 2.5 min late (Sim Hours); discovery ✅ (20 q, 3 rules; kinds from the contract, currency `XXX`), build ✅ (2 sessions, $0.059, `e7a3d40`), **examiner failed** before writing | This machine lost DNS for a few seconds: both model routes failed with `EAI_AGAIN` inside the 0.5 + 1.5 s retries. Model calls now retry after 1, 3, 9, 27 s (~40 s). Ended by Claude. |
