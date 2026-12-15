import { discoverStage } from "../discovery/discover-stage.js";
import { gateStages, type GateOptions } from "../gate/gate-stages.js";
import type { Order } from "./order-store.js";
import type { Stage } from "./order-pipeline.js";

/**
 * The stages each kind of order runs through, in order. A new-product order is discovered, gated
 * and released. The change order's stages arrive with ticket 11; until then it ends `failed` after
 * its last stage, saying no stage releases it.
 */
export function stagesFor(kind: Order["kind"], gate: GateOptions): Stage[] {
  if (kind === "new_product") return [discoverStage(), ...gateStages(gate)];
  return [];
}
