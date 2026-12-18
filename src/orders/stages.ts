import { discoverStage } from "../discovery/discover-stage.js";
import { changeStages, gateStages, type GateOptions } from "../gate/gate-stages.js";
import type { DiscoveryModels } from "../discovery/model-calls.js";
import { implementStage, type BuildOptions } from "../build/implement-stage.js";
import { checkStage, type CheckOptions } from "../examiner/check-stage.js";
import { builtChangeStages } from "../change/change-stages.js";
import type { Order } from "./order-store.js";
import type { Stage } from "./order-pipeline.js";

/**
 * The stages each kind of order runs through, in order. A new-product order is discovered, gated
 * and released; a change order is read into a new policy, gated, and switched live (ticket 11).
 */
export function stagesFor(order: Pick<Order, "kind" | "productId">, gate: GateOptions, models: DiscoveryModels | undefined, build: BuildOptions, check: CheckOptions): Stage[] {
  const { kind } = order;
  if (kind === "new_product") return [discoverStage({ models }), implementStage(build), checkStage(check), ...gateStages(gate)];
  // A product the harness built changes by editing its code; the interim reference desk changes by policy (ADR 0009).
  const live = gate.versions.live(order.productId);
  if (gate.deploy === "built" && live && gate.versions.productDir(order.productId, live)) return builtChangeStages({ gate, models, build, check });
  return changeStages(gate);
}
