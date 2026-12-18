// Opt-in smoke tests of the real model routes (issue 02). They spend real (tiny) usage, so they run
// only with MODEL_SMOKE=1 and the route's key: `MODEL_SMOKE=1 node --env-file=.env node_modules/.bin/vitest run test/models-smoke.test.ts`.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelRouterFromEnv } from "../src/models/config.js";

const env = process.env;
const on = env.MODEL_SMOKE === "1";
const ask = { messages: [{ role: "user" as const, content: "Reply with the single word ok." }], maxTokens: 20 };

describe.skipIf(!on)("real model routes", () => {
  it.skipIf(!env.NVIDIA_API_KEY)("NVIDIA answers, free", async () => {
    const { router } = modelRouterFromEnv({ NVIDIA_API_KEY: env.NVIDIA_API_KEY, MODEL_ROUTES_READER: "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b" });
    const r = await router.chat("reader", ask);
    expect(r).toMatchObject({ costKind: "free", costUsd: 0 });
    console.log(JSON.stringify({ route: r.route, tokensIn: r.tokensIn, tokensOut: r.tokensOut, durationMs: r.durationMs, text: r.text.slice(0, 40) }));
  }, 60_000);

  it.skipIf(!env.OPENROUTER_API_KEY)("OpenRouter answers, billed, with its cost", async () => {
    const { router } = modelRouterFromEnv({ OPENROUTER_API_KEY: env.OPENROUTER_API_KEY, MODEL_ROUTES_DISCOVERY: "openrouter:anthropic/claude-haiku-5.5" });
    const r = await router.chat("discovery", ask);
    expect(r.costKind).toBe("billed");
    expect(r.costUsd).toBeGreaterThan(0);
    console.log(JSON.stringify({ route: r.route, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd, text: r.text.slice(0, 40) }));
  }, 60_000);

  it.skipIf(env.HARNESS_SUBSCRIPTION !== "claude-code")("Claude Code runs on the subscription", async () => {
    const { router } = modelRouterFromEnv({ HARNESS_SUBSCRIPTION: "claude-code", MODEL_ROUTES_IMPLEMENT: "claude-code-subscription:haiku" });
    const cwd = mkdtempSync(join(tmpdir(), "cc-smoke-"));
    const r = await router.agent("implement", { prompt: "Reply with the single word ok.", cwd, maxTurns: 1, maxBudgetUsd: 0.05, timeoutMs: 120_000, allowedTools: [] });
    expect(r).toMatchObject({ costKind: "api_equivalent", finished: true });
    console.log(JSON.stringify({ route: r.route, harness: r.harness, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd, turns: r.turns }));
  }, 150_000);
});
