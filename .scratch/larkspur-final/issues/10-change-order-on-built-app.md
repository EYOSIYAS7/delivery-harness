# 10: Change order on a built product

**What to build:** A change order updates the mold (v2; a follow-up question to the person who sent it if the text leaves something open, logged like discovery), the examiner updates the checks, Claude Code (route `change_edit`, Haiku on OpenRouter first) edits the product on a new commit naming a new issue and the run, the gate re-runs, the new version starts beside the old one and takes traffic on health, the old one drains, and `report_change_live` goes out with the product commit. Tickets opened before the change keep the rule in force when they were opened (ADR 0003). See spec stories 42–43.

**Blocked by:** 09 (Deploy a built version)

**Status:** done (with fakes; not run against real GitHub or a real model)

- [x] Each step a ledger line; the change's total time and cost add up from them (for `RESULTS.md`, per accepted change).
- [x] A change the harness cannot express fails safely: the live version is untouched, the order ends `failed` with a note.
- [x] Seam A test: deliveries keep flowing through the change; none missed or answered twice.
- [x] Time from change order to `report_change_live` recorded; target: under 10 real minutes.

## Comments

**2026-12-18, done:** `src/change/`: `change-mold.ts` (stage `change-mold`: a model decides whether the order is a change to the rules and whether one follow-up question to someone from the earlier conversation is needed; the question is logged like discovery, numbered after the earlier ones, in the change order's own conversation file; a model writes the next mold version; code refuses an update where a changed or new rule lacks `change {order_id, effective_from = the order's virtual_now, previous_statement}`, where an untouched rule claims a change, where a rule vanished, or where nothing changed; one repair), `change-edit.ts` (stage `change-edit`: from the commit the live version runs, on branch `change/<order>`, the new mold is committed as the harness's commit, a new issue is opened, a `change_edit` session (the Claude Code route; Haiku on OpenRouter first, per ADR 0010) edits the product under the same caps as a build, the product's own tests must pass with one repair; commits are the App's with the issue and run), `prompt.ts`, `change-stages.ts` (the order of stages). Then the existing `check` stage runs on the new mold (the examiner is told which rules changed and from when, and writes a case on each side of `effective_from`), then `build` (only the commit the checks passed on), `test-decisions` (a note), `deploy-health` (the new version starts beside the old one from its own checkout), `deploy-switch` (flips the live pointer, `report_change_live` with the product commit, the old version drains).

- **A product the harness built** changes this way; a product on the interim reference desk still changes by policy (ADR 0009), chosen when the order is taken (`stagesFor` now gets the order).
- **Tickets opened before the change** keep the earlier rule: the builder is told so in the prompt and the examiner writes a check for it; the harness cannot enforce it in the generated code, so it rests on those two.
- **Time and cost:** every step is a ledger line; `deploy-switch` writes `records/changes/<product>/<order>.json` with seconds from the first line to the report, tokens and cost (summed from the order's lines) and `under_ten_minutes`.
- **Fails safely:** the live version is never touched before the switch; `change-mold`, `change-edit`, `check` and `build` failures end the order with a note and leave version, pointer and processes as they were (tested for an inexpressible change, an update that changes no rule, an edit that changes nothing, and a changed product that fails its checks).
- **Tests:** `test/change-built.test.ts` (11): a change under traffic (deliveries every 40 ms, none missed or doubled, old version before, new after, drain), ledger order and totals, the follow-up question and mold v2, the branch and issue, the report and the old checkout untouched, and the four safe failures, plus the validation rules.
- **Not done:** no real model has made a change yet (a real Claude Code edit, a real examiner or planner), so how well Haiku follows "decide by the ticket's opened time" is unseen; a second change on a product after a failed change relies on resetting the working copy to the live commit (tested once, the failure cases leave the branch behind, which the next change resets).
