// Opt-in: discovery with a real model against the fake Larkspur world (issue 04). Run with
// `MODEL_SMOKE=1 node --env-file=.env node_modules/.bin/vitest run test/discovery-smoke.test.ts`.
// It uses the discovery route in the environment (NVIDIA alone is enough, and free) and prints what it asked.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverStage } from "../src/discovery/discover-stage.js";
import type { Mold } from "../src/discovery/mold-schema.js";
import { modelRouterFromEnv } from "../src/models/config.js";
import { Records } from "../src/records.js";
import { createLarkspurWorld, LARKSPUR_APP_TOKEN, LARKSPUR_FACTORY_TOKEN, LARKSPUR_WORLD_URL } from "./fake-larkspur-world.js";

const env = process.env;

describe.skipIf(env.MODEL_SMOKE !== "1" || (!env.NVIDIA_API_KEY && !env.OPENROUTER_API_KEY))("discovery with a real model", () => {
  it("asks the Larkspur people sensible questions and writes a valid mold", async () => {
    const { router } = modelRouterFromEnv({
      ...env,
      HARNESS_SUBSCRIPTION: "",
      MODEL_ROUTES_DISCOVERY: env.OPENROUTER_API_KEY ? "openrouter:anthropic/claude-haiku-5.5" : "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b",
    });
    const dir = mkdtempSync(join(tmpdir(), "discovery-smoke-"));
    try {
      const world = createLarkspurWorld();
      const records = new Records(dir);
      const result = await discoverStage({ models: router, questionBudget: Number(env.SMOKE_QUESTIONS ?? 10) }).run({
        order: {
          orderId: "lk-smoke", runId: "run_smoke", kind: "new_product", productId: "larkspur-pantry-smoke0001", clientName: "Larkspur Pantry",
          requestText: "Customers write to us to skip, pause, cancel, change addresses, swap meals and complain about missing or spoiled items. Build a box desk that handles these tickets end to end in our systems and keeps the kitchen and accounts right. Talk to the team.",
          virtualNow: "2026-12-13T18:00:00Z",
          world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
          state: "discovering", stage: "discover", note: "", release: null,
        },
        world: await world.connect({ url: LARKSPUR_WORLD_URL, token: LARKSPUR_FACTORY_TOKEN }),
        connectWorld: world.connect,
        records,
        stopping: () => false,
      });
      console.log(result.note, JSON.stringify({ model: result.model, tokens: result.tokens, costUsd: result.costUsd }));
      for (const q of world.questions()) console.log(`  -> ${q.persona_id}: ${q.question}`);
      if (result.outcome === "passed") {
        const mold = records.readMoldJson("larkspur-pantry-smoke0001", "v1") as Mold;
        for (const r of mold.rules) console.log(`  rule ${r.id} ${r.title} [${r.source.kind}]`);
      }
      expect(result.outcome).toBe("passed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 600_000);
});
