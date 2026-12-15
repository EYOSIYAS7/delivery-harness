import { discoverStage } from "../discovery/discover-stage.js";
import type { Order } from "./order-store.js";
import type { Stage } from "./order-pipeline.js";

/**
 * The stages each kind of order runs through, in order. Build, test and deploy arrive with
 * ticket 05 and the change order's stages with ticket 11; until then an order ends `failed`
 * after its last stage, saying no stage releases it.
 */
export function stagesFor(kind: Order["kind"]): Stage[] {
  if (kind === "new_product") return [discoverStage()];
  return [];
}
