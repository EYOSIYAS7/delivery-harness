import type { BuildOptions } from "../build/implement-stage.js";
import { checkStage, type CheckOptions } from "../examiner/check-stage.js";
import type { DiscoveryModels } from "../discovery/model-calls.js";
import {
  BUILT_TESTS_NOTE,
  builtOf,
  builtStage,
  startAndCheckHealth,
  stoppableStage,
  switchLive,
  type GateOptions,
} from "../gate/gate-stages.js";
import type { Stage } from "../orders/order-pipeline.js";
import { changeEditStage } from "./change-edit.js";
import { changeMoldStage } from "./change-mold.js";

/**
 * A change order on a built product (spec stories 42-43): the mold is updated (with a follow-up question if the change
 * leaves something open), the builder edits the product from the live commit on a branch, the examiner writes checks
 * from the new mold and the changed product must pass them, then the new version starts beside the old one, takes
 * traffic once healthy, and the old one drains. Any failure ends the order and leaves the live version as it was.
 */
export function builtChangeStages(a: { gate: GateOptions; models: DiscoveryModels | undefined; build: BuildOptions; check: CheckOptions }): Stage[] {
  const { gate, models, build, check } = a;
  return [
    changeMoldStage({ models }),
    changeEditStage({
      repos: build.repos,
      agents: build.agents,
      versions: gate.versions,
      buildsDir: build.buildsDir,
      harnessCommit: build.harnessCommit,
      ...(build.testSandbox ? { testSandbox: build.testSandbox } : {}),
      ...(build.runTests ? { runTests: build.runTests } : {}),
      ...(build.maxTurns !== undefined ? { maxTurns: build.maxTurns } : {}),
      ...(build.sessionBudgetUsd !== undefined ? { sessionBudgetUsd: build.sessionBudgetUsd } : {}),
      ...(build.sessionLimitMs !== undefined ? { sessionLimitMs: build.sessionLimitMs } : {}),
    }),
    checkStage(check),
    stoppableStage("build", "building", async (ctx) => {
      const built = builtOf(gate, ctx);
      return built ? builtStage(gate, built) : { outcome: "failed", note: "The change left no build record to release." };
    }),
    stoppableStage("test-decisions", "testing", async () => ({ outcome: "passed", note: BUILT_TESTS_NOTE })),
    stoppableStage("deploy-health", "deploying", async (ctx) => startAndCheckHealth(gate, ctx)),
    stoppableStage("deploy-switch", "deploying", async (ctx) => switchLive(gate, ctx)),
  ];
}
