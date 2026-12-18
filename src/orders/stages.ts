import { discoverStage } from "../discovery/discover-stage.js";
import { changeStages, gateStages, type GateOptions } from "../gate/gate-stages.js";
import type { DiscoveryModels } from "../discovery/model-calls.js";
import { implementStage, type BuildOptions } from "../build/implement-stage.js";
import { checkStage, type CheckOptions } from "../examiner/check-stage.js";
import type { Order } from "./order-store.js";
import type { Stage } from "./order-pipeline.js";

/**
 * The stages each kind of order runs through, in order. A new-product order is discovered, gated
 * and released; a change order is read into a new policy, gated, and switched live (ticket 11).
 */
export function stagesFor(kind: Order["kind"], gate: GateOptions, models: DiscoveryModels | undefined, build: BuildOptions, check: CheckOptions): Stage[] {
  if (kind === "new_product") return [discoverStage({ models }), implementStage(build), checkStage(check), ...gateStages(gate)];
  return changeStages(gate);
}
