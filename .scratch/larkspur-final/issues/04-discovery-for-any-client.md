# 04: Discovery for any client, and the mold

**What to build:** The harness's discovery stage, replacing the questions scripted for Halden Trail (`src/discovery/halden-trail.ts`). It reads `view`, both tool lists, every policy page and a few practice records; a model (route `discovery`) keeps a list of open topics and picks each next question and the person to ask; it stops when every topic is answered or defaulted, or at the question budget (default 45 of 60). A model then writes the mold from the logged conversation. See spec stories 8–15.

**Blocked by:** 02 (Model routes), 03 (Fake Larkspur world)

**Status:** ready-for-agent

- [ ] Opening reads saved under `world/<run>/` (view, tools for both tokens, policy pages, sample records).
- [ ] Each question/answer appended to `conversations/<run>/<order>.jsonl` with number, person, topic, and the model call's tokens.
- [ ] The stop rule and the budget hold; a failed `ask_person` is retried once and logged, never counted twice.
- [ ] `mold.json` (machine-read: services and tool names from `tools/list`, delivery kinds and payloads, channels, approval limit, time zones, money units, rules) and `mold.md` (readable). Each rule names its source (`person`, `question #`) or is `DEFAULT` with a reason; contradictions keep both sides and the winner.
- [ ] Mold validated by code (zod) before the build; an invalid mold is repaired once by the model, then the order fails.
- [ ] Discovery is one ledger line with its questions, tokens and cost.
- [ ] Tested with a scripted model against the fake Larkspur world; Halden Trail's saved conversation can be replayed into the mold writer (for 11).
