# 04: Discovery for any client, and the mold

**What to build:** The harness's discovery stage, replacing the questions scripted for Halden Trail (`src/discovery/halden-trail.ts`). It reads `view`, both tool lists, every policy page and a few practice records; a model (route `discovery`) keeps a list of open topics and picks each next question and the person to ask; it stops when every topic is answered or defaulted, or at the question budget (default 45 of 60). A model then writes the mold from the logged conversation. See spec stories 8–15.

**Blocked by:** 02 (Model routes), 03 (Fake Larkspur world)

**Status:** done (this commit). Code in `src/discovery/` (`opening`, `planner`, `mold-schema`, `mold-writer`, `discover-stage`, `model-calls`, `data-block`); tests `test/discovery.test.ts` (scripted model, fake Larkspur) and opt-in `test/discovery-smoke.test.ts`.

- [x] Opening reads saved under `world/<run>/` (view, tools for both tokens, policy pages, sample records).
- [x] Each question/answer appended to `conversations/<run>/<order>.jsonl` with number, person, topic, and the model call's tokens.
- [x] The stop rule and the budget hold; a failed `ask_person` is retried once and logged, never counted twice.
- [x] `mold.json` (machine-read: services and tool names from `tools/list`, delivery kinds and payloads, channels, approval limit, time zones, money units, rules) and `mold.md` (readable). Each rule names its source (`person`, `question #`) or is `DEFAULT` with a reason; contradictions keep both sides and the winner.
- [x] Mold validated by code (zod) before the build; an invalid mold is repaired once by the model, then the order fails.
- [x] Discovery is one ledger line with its questions, tokens and cost.
- [x] Tested with a scripted model against the fake Larkspur world; Halden Trail's saved conversation can be replayed into the mold writer (for 11).

## Notes

- The mold is written to `records/molds/<product>/v1.json` and `v1.md` (not yet the product repository: issue 07 commits both there). `mold.md` is rendered by code from `mold.json`; only the JSON body is model-written. Tool names are filled by code from both `tools/list` answers.
- Every cited answer is checked against the conversation (question exists, the person named gave it, policy page was read). Invalid: one repair with the problems named, then the order fails.
- The old scripted Halden questions and mold writer are deleted (`halden-trail.ts`, old `mold.ts`). Discovery needs a model route; with none it fails with a plain note. Tests inject `test/scripted-models.ts` (a real `ModelRouter` over a scripted route) by default in `startTestFrontDoor`.
- The gate's smoke post now takes its channel from the mold's first channel (fallback `refund-approvals`). Closes the finding in issue 03.
- Real-model check (NVIDIA Nemotron, free, against the fake Larkspur whose answers are canned): 12 questions, sensible ones to the right people, valid mold with 6 rules. Replace the canned answers' limits by the real run's. Command: `MODEL_SMOKE=1 SMOKE_QUESTIONS=14 node --env-file=.env node_modules/.bin/vitest run test/discovery-smoke.test.ts --silent=false`.
- Seen with the real model: it sometimes repeats a question the fake already answered; the planner is told so and retries (3 tries), then stops asking and goes to the mold. The mold writer sometimes marks contradictions that are not (5 in one run): watch this in the Halden dry run (11).
- A discovery on the real world costs about 6 to 8 planner calls of ~3k tokens per 10 questions; on OpenRouter Haiku that is cents. Not yet measured there (no key).
- Halden Trail's saved conversation (`test/fixtures/halden-conversation.jsonl`) replays into the mold writer (`exchangesOf` numbers its questions and takes the person's words out of the envelope).
