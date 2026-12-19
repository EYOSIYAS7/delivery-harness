// Model routes (issue 02): every model call runs on a named route, is capped by its account's budget,
// falls back along its stage's chain, and reports tokens, cost and what kind of cost it is.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { RouteBudget, spendFromLedger } from "../src/models/budget.js";
import { chatRoute } from "../src/models/chat-route.js";
import { claudeCodeRoute, type RunProcess } from "../src/models/claude-code-route.js";
import { modelRouterFromEnv } from "../src/models/config.js";
import { ModelRouter } from "../src/models/router.js";
import { RouteExhaustedError, type AgentRequest, type AgentResult, type AgentRoute, type ChatResult, type ChatRoute } from "../src/models/types.js";

const realResult = readFileSync(new URL("./fixtures/claude-code-result.json", import.meta.url), "utf8");

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const okBody = (text: string, usage: Record<string, unknown> = { prompt_tokens: 120, completion_tokens: 30 }) => ({
  choices: [{ message: { content: text } }],
  usage,
});

const noSleep = async () => {};

describe("a chat route", () => {
  it("answers the text with tokens and the cost OpenRouter reports, as billed", async () => {
    const sent: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const route = chatRoute({
      name: "openrouter/sonnet",
      account: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1/",
      apiKey: "k-test",
      model: "anthropic/claude-sonnet-5.5",
      costKind: "billed",
      extraBody: { usage: { include: true } },
      sleep: noSleep,
      fetch: async (url, init) => {
        sent.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
        return jsonResponse(200, okBody("Ask Declan about cutoffs.", { prompt_tokens: 1000, completion_tokens: 50, cost: 0.0025 }));
      },
    });
    const result = await route.chat({ messages: [{ role: "user", content: "next question?" }], maxTokens: 200 });
    expect(result).toMatchObject({
      text: "Ask Declan about cutoffs.",
      route: "openrouter/sonnet",
      account: "openrouter",
      harness: "chat-api",
      model: "anthropic/claude-sonnet-5.5",
      tokensIn: 1000,
      tokensOut: 50,
      costUsd: 0.0025,
      costKind: "billed",
    });
    expect(sent[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent[0]!.auth).toBe("Bearer k-test");
    expect(sent[0]!.body).toMatchObject({ model: "anthropic/claude-sonnet-5.5", max_tokens: 200, usage: { include: true } });
  });

  it("works the cost out from the price per million tokens when the service reports none", async () => {
    const route = chatRoute({
      name: "x", account: "openrouter", baseUrl: "https://x/v1", apiKey: "k", model: "m", costKind: "billed",
      pricing: { inPerMillion: 2, outPerMillion: 10 },
      fetch: async () => jsonResponse(200, okBody("hi", { prompt_tokens: 1_000_000, completion_tokens: 100_000 })),
    });
    expect((await route.chat({ messages: [{ role: "user", content: "hi" }] })).costUsd).toBeCloseTo(3);
  });

  it("counts a free route's calls at no cost", async () => {
    const route = chatRoute({
      name: "nvidia/nemotron", account: "nvidia", baseUrl: "https://n/v1", apiKey: "k", model: "nemotron", costKind: "free",
      fetch: async () => jsonResponse(200, okBody("hi", { prompt_tokens: 10, completion_tokens: 2, cost: 9 })),
    });
    expect(await route.chat({ messages: [{ role: "user", content: "hi" }] })).toMatchObject({ costUsd: 0, costKind: "free", tokensIn: 10 });
  });

  it("retries a temporary failure (429, 5xx) and then answers", async () => {
    let calls = 0;
    const route = chatRoute({
      name: "x", account: "nvidia", baseUrl: "https://n/v1", apiKey: "k", model: "m", costKind: "free", sleep: noSleep,
      fetch: async () => (++calls < 3 ? jsonResponse(calls === 1 ? 429 : 503, {}) : jsonResponse(200, okBody("third time"))),
    });
    expect((await route.chat({ messages: [{ role: "user", content: "hi" }] })).text).toBe("third time");
    expect(calls).toBe(3);
  });

  it("never retries a permanent failure", async () => {
    let calls = 0;
    const route = chatRoute({
      name: "x", account: "nvidia", baseUrl: "https://n/v1", apiKey: "k", model: "m", costKind: "free", sleep: noSleep,
      fetch: async () => (calls++, jsonResponse(400, { error: "bad model" })),
    });
    await expect(route.chat({ messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(/HTTP 400/);
    expect(calls).toBe(1);
  });

  it("calls a spent key (402 payment required) exhausted, without retrying", async () => {
    let calls = 0;
    const route = chatRoute({
      name: "x", account: "openrouter", baseUrl: "https://o/v1", apiKey: "k", model: "m", costKind: "billed", sleep: noSleep,
      fetch: async () => (calls++, jsonResponse(402, { error: { message: "Insufficient credits" } })),
    });
    await expect(route.chat({ messages: [{ role: "user", content: "hi" }] })).rejects.toBeInstanceOf(RouteExhaustedError);
    expect(calls).toBe(1);
  });

  it("spreads its retries with jitter", async () => {
    const waits: number[] = [];
    let calls = 0;
    const route = chatRoute({
      name: "x", account: "nvidia", baseUrl: "https://n/v1", apiKey: "k", model: "m", costKind: "free",
      retryDelaysMs: [1000, 2000],
      random: () => 0,
      sleep: async (ms) => void waits.push(ms),
      fetch: async () => (++calls < 3 ? jsonResponse(503, {}) : jsonResponse(200, okBody("ok"))),
    });
    await route.chat({ messages: [{ role: "user", content: "hi" }] });
    expect(waits).toEqual([500, 1000]); // random 0 → half the delay
  });
});

describe("a model call through a network outage (contract-check attempt 13)", () => {
  it("rides out about 40 s of failed lookups by default: tries after 1, 3, 9 and 27 s", async () => {
    const waits: number[] = [];
    let calls = 0;
    const route = chatRoute({
      name: "x", account: "openrouter", baseUrl: "https://o/v1", apiKey: "k", model: "m", costKind: "free",
      random: () => 0.5,
      sleep: async (ms) => void waits.push(ms),
      fetch: async () => {
        if (++calls < 5) throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo EAI_AGAIN openrouter.ai"), { code: "EAI_AGAIN" }) });
        return jsonResponse(200, okBody("ok"));
      },
    });
    expect((await route.chat({ messages: [{ role: "user", content: "hi" }] })).text).toBe("ok");
    expect(waits).toEqual([1000, 3000, 9000, 27000]);
  });
});

describe("a Claude Code route", () => {
  const request: AgentRequest = {
    prompt: "Build the box desk from mold/mold.md.",
    cwd: "/work/larkspur",
    maxTurns: 30,
    maxBudgetUsd: 1.5,
    timeoutMs: 900_000,
    allowedTools: ["Read", "Edit", "Write", "Bash(npm test)"],
  };

  function recorder(stdout: string, extra: Partial<Awaited<ReturnType<RunProcess>>> = {}) {
    const calls: Array<Parameters<RunProcess>> = [];
    const run: RunProcess = async (...args) => {
      calls.push(args);
      return { code: 0, stdout, stderr: "", timedOut: false, ...extra };
    };
    return { calls, run };
  }

  it("runs claude headless on the subscription, prompt on stdin, and reads the real JSON result", async () => {
    const { calls, run } = recorder(realResult);
    const route = claudeCodeRoute({ name: "subscription/sonnet", account: "subscription", model: "sonnet", auth: { kind: "subscription" }, run, version: "2.1.351" });
    const result = await route.run(request);

    expect(result).toMatchObject({
      text: "ok",
      route: "subscription/sonnet",
      account: "subscription",
      harness: "claude-code 2.1.351",
      model: "sonnet",
      tokensIn: 2 + 5098 + 8881,
      tokensOut: 4,
      costUsd: 0.0011026100000000002,
      costKind: "api_equivalent",
      turns: 1,
      finished: true,
      stopReason: "success",
    });
    const [command, args, options] = calls[0]!;
    expect(command).toBe("claude");
    expect(args).toEqual(expect.arrayContaining(["-p", "--output-format", "json", "--model", "sonnet", "--max-turns", "30", "--max-budget-usd", "1.5", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands"]));
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Edit,Write,Bash(npm test)");
    // --bare never reads the OAuth login, so the subscription route must not use it.
    expect(args).not.toContain("--bare");
    expect(args).not.toContain(request.prompt);
    expect(options.input).toBe(request.prompt);
    expect(options.cwd).toBe("/work/larkspur");
    expect(options.timeoutMs).toBe(900_000);
  });

  it("hands the builder no secrets: only a short list of environment variables passes", async () => {
    const { calls, run } = recorder(realResult);
    const route = claudeCodeRoute({
      name: "s", account: "subscription", model: "sonnet", auth: { kind: "subscription" }, run,
      env: { PATH: "/usr/bin", HOME: "/home/me", NVIDIA_API_KEY: "secret", OPENROUTER_API_KEY: "secret", SIMHOURS_RELAY_KEY: "secret", ANTHROPIC_API_KEY: "sk-x", GITHUB_APP_PRIVATE_KEY_PATH: "/k.pem" },
    });
    await route.run(request);
    const env = calls[0]![2].env;
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/me" });
  });

  it("runs on OpenRouter through ANTHROPIC_BASE_URL in bare mode, billed", async () => {
    const { calls, run } = recorder(realResult);
    const route = claudeCodeRoute({
      name: "openrouter/haiku", account: "openrouter", model: "anthropic/claude-haiku-5.5",
      auth: { kind: "api", baseUrl: "https://openrouter.ai/api", apiKey: "or-key" }, run, env: { PATH: "/usr/bin", HOME: "/h" },
    });
    const result = await route.run(request);
    const [, args, options] = calls[0]!;
    expect(args).toContain("--bare");
    expect(options.env).toEqual({ PATH: "/usr/bin", HOME: "/h", ANTHROPIC_BASE_URL: "https://openrouter.ai/api", ANTHROPIC_AUTH_TOKEN: "or-key", ANTHROPIC_API_KEY: "" });
    expect(result.costKind).toBe("billed");
  });

  it("reports a session stopped by its turn cap as not finished, with what it used", async () => {
    const stopped = JSON.stringify({ ...JSON.parse(realResult), subtype: "error_max_turns", is_error: true, num_turns: 30, result: "" });
    const route = claudeCodeRoute({ name: "s", account: "subscription", model: "sonnet", auth: { kind: "subscription" }, run: recorder(stopped).run });
    expect(await route.run(request)).toMatchObject({ finished: false, stopReason: "error_max_turns", turns: 30, costUsd: 0.0011026100000000002 });
  });

  it("calls the subscription exhausted when its usage limit is reached", async () => {
    const limited = JSON.stringify({ ...JSON.parse(realResult), subtype: "success", is_error: true, api_error_status: 429, result: "Claude AI usage limit reached|1766116800" });
    const route = claudeCodeRoute({ name: "s", account: "subscription", model: "sonnet", auth: { kind: "subscription" }, run: recorder(limited).run });
    await expect(route.run(request)).rejects.toBeInstanceOf(RouteExhaustedError);
  });

  it("fails clearly when claude gives no result (timed out, or crashed)", async () => {
    const route = claudeCodeRoute({ name: "s", account: "subscription", model: "sonnet", auth: { kind: "subscription" }, run: recorder("", { code: null, timedOut: true }).run });
    await expect(route.run(request)).rejects.toThrow(/did not finish within 900 s/);
    const crashed = claudeCodeRoute({ name: "s", account: "subscription", model: "sonnet", auth: { kind: "subscription" }, run: recorder("", { code: 1, stderr: "Not logged in" }).run });
    await expect(crashed.run(request)).rejects.toThrow(/exit 1.*Not logged in/);
  });
});

describe("the budget", () => {
  it("allows an account until its cap, then refuses it", () => {
    const budget = new RouteBudget({ openrouter: 2.75 });
    expect(budget.check("openrouter")).toEqual({ ok: true, remainingUsd: 2.75 });
    budget.record("openrouter", 2.0);
    expect(budget.check("openrouter")).toEqual({ ok: true, remainingUsd: 0.75 });
    budget.record("openrouter", 0.8);
    expect(budget.check("openrouter")).toMatchObject({ ok: false });
  });

  it("leaves an account with no cap unlimited", () => {
    const budget = new RouteBudget({});
    budget.record("nvidia", 0);
    expect(budget.check("nvidia")).toEqual({ ok: true, remainingUsd: Infinity });
  });

  it("refuses a retired account for the rest of the run", () => {
    const budget = new RouteBudget({});
    budget.retire("openrouter", "payment required");
    expect(budget.check("openrouter")).toEqual({ ok: false, reason: "retired: payment required" });
  });

  it("starts from what the ledger already spent since a given time", () => {
    const lines = [
      { account: "subscription", cost_usd: 1.25, started_at: "2026-12-18T10:00:00Z" },
      { account: "subscription", cost_usd: 9, started_at: "2026-12-10T10:00:00Z" },
      { account: "openrouter", cost_usd: 0.5, started_at: "2026-12-18T11:00:00Z" },
      { stage: "discover", cost_usd: 0, started_at: "2026-12-16T11:00:00Z" },
    ];
    expect(spendFromLedger(lines, "2026-12-17T00:00:00Z")).toEqual({ subscription: 1.25, openrouter: 0.5 });
  });
});

function fakeChat(name: string, account: string, answer: () => Promise<string>, costUsd = 0.01): ChatRoute {
  return {
    name,
    account,
    model: `${name}-model`,
    async chat() {
      const text = await answer();
      return { text, route: name, account, harness: "chat-api", model: `${name}-model`, tokensIn: 10, tokensOut: 5, costUsd, costKind: "billed", durationMs: 1 } satisfies ChatResult;
    },
  };
}

function fakeAgent(name: string, account: string, seen: AgentRequest[] = []): AgentRoute {
  return {
    name,
    account,
    model: `${name}-model`,
    async run(request) {
      seen.push(request);
      return { text: "done", route: name, account, harness: "claude-code test", model: `${name}-model`, tokensIn: 100, tokensOut: 50, costUsd: 0.4, costKind: "api_equivalent", durationMs: 1, turns: 3, finished: true, stopReason: "success" } satisfies AgentResult;
    },
  };
}

describe("the router", () => {
  const ask = { messages: [{ role: "user" as const, content: "hi" }] };

  it("uses a stage's first route and records its spend", async () => {
    const budget = new RouteBudget({ openrouter: 1 });
    const router = new ModelRouter({ chat: { discovery: [fakeChat("or", "openrouter", async () => "first")] }, agent: {}, budget });
    const result = await router.chat("discovery", ask);
    expect(result).toMatchObject({ text: "first", route: "or", stage: "discovery", skipped: [] });
    expect(budget.spent("openrouter")).toBeCloseTo(0.01);
  });

  it("falls back to the next route when one fails, and says why", async () => {
    const router = new ModelRouter({
      chat: { discovery: [fakeChat("or", "openrouter", async () => { throw new Error("HTTP 500"); }), fakeChat("nv", "nvidia", async () => "second")] },
      agent: {},
      budget: new RouteBudget({}),
    });
    const result = await router.chat("discovery", ask);
    expect(result.text).toBe("second");
    expect(result.skipped).toEqual([{ route: "or", reason: "HTTP 500" }]);
  });

  it("skips an account at its cap, and retires one whose key is spent", async () => {
    const budget = new RouteBudget({ subscription: 0.5 });
    budget.record("subscription", 0.5);
    const spent = fakeChat("or", "openrouter", async () => { throw new RouteExhaustedError("payment required"); });
    const router = new ModelRouter({ chat: { discovery: [fakeChat("sub", "subscription", async () => "no"), spent, fakeChat("nv", "nvidia", async () => "yes")] }, agent: {}, budget });
    const result = await router.chat("discovery", ask);
    expect(result.text).toBe("yes");
    expect(result.skipped.map((s) => s.route)).toEqual(["sub", "or"]);
    expect(budget.check("openrouter")).toMatchObject({ ok: false });
  });

  it("moves to the next route when a reply fails the caller's check, booking the refused reply", async () => {
    const budget = new RouteBudget({});
    const router = new ModelRouter({ chat: { examiner: [fakeChat("nv", "nvidia", async () => "{broken", 0), fakeChat("or", "openrouter", async () => "{}")] }, agent: {}, budget });
    const result = await router.chat("examiner", ask, (r) => { JSON.parse(r.text); });
    expect(result.text).toBe("{}");
    expect(result.route).toBe("or");
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({ route: "nv" });
    expect(result.skipped[0]!.reason).toMatch(/reply refused: .*JSON/);
    expect(result.rejected.map((r) => r.route)).toEqual(["nv"]);
    expect(budget.spent("openrouter")).toBeCloseTo(0.01);
  });

  it("fails when every route's reply fails the caller's check", async () => {
    const router = new ModelRouter({ chat: { examiner: [fakeChat("nv", "nvidia", async () => "nope")] }, agent: {}, budget: new RouteBudget({}) });
    await expect(router.chat("examiner", ask, () => { throw new Error("not JSON"); })).rejects.toThrow(/no route could answer stage examiner.*nv: reply refused: not JSON/);
  });

  it("fails when every route of a stage is out", async () => {
    const router = new ModelRouter({ chat: { discovery: [fakeChat("or", "openrouter", async () => { throw new Error("down"); })] }, agent: {}, budget: new RouteBudget({}) });
    await expect(router.chat("discovery", ask)).rejects.toThrow(/no route could answer stage discovery.*or: down/);
    await expect(router.chat("unknown", ask)).rejects.toThrow(/no routes for stage unknown/);
  });

  it("caps a Claude Code session at what its account has left", async () => {
    const seen: AgentRequest[] = [];
    const budget = new RouteBudget({ subscription: 1 });
    budget.record("subscription", 0.7);
    const router = new ModelRouter({ chat: {}, agent: { implement: [fakeAgent("sub", "subscription", seen)] }, budget });
    const result = await router.agent("implement", { prompt: "p", cwd: "/w", maxTurns: 30, maxBudgetUsd: 1.5, timeoutMs: 1000, allowedTools: [] });
    expect(seen[0]!.maxBudgetUsd).toBeCloseTo(0.3);
    expect(result).toMatchObject({ stage: "implement", turns: 3 });
    expect(budget.spent("subscription")).toBeCloseTo(1.1);
  });
});

describe("a chat call on the subscription (claude -p, no tools)", () => {
  it("sends the system and user text to claude with no tool allowed, in an empty folder, and answers its text as api_equivalent", async () => {
    const { agentAsChat } = await import("../src/models/claude-code-chat.js");
    const calls: Array<Parameters<RunProcess>> = [];
    const run: RunProcess = async (...args) => {
      calls.push(args);
      return { code: 0, stdout: JSON.stringify({ type: "result", subtype: "success", result: '{"ok":true}', num_turns: 1, total_cost_usd: 0.002, usage: { input_tokens: 40, output_tokens: 8 } }), stderr: "", timedOut: false };
    };
    const agent = claudeCodeRoute({ name: "subscription/claude-code-chat:haiku", account: "subscription", model: "haiku", auth: { kind: "subscription" }, run });
    const route = agentAsChat(agent);
    const out = await route.chat({ messages: [{ role: "system", content: "You write JSON." }, { role: "user", content: "Say ok." }] });
    expect(out).toMatchObject({ text: '{"ok":true}', account: "subscription", costKind: "api_equivalent", tokensIn: 40, tokensOut: 8, costUsd: 0.002 });
    const [, args, options] = calls[0]!;
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("");
    expect(args[args.indexOf("--append-system-prompt") + 1]).toBe("You write JSON.");
    expect(options.input).toContain("Say ok.");
    expect(options.cwd).toMatch(/claude-chat-/);
  });

  it("refuses an answer that is not a finished session, so the router can say so", async () => {
    const { agentAsChat } = await import("../src/models/claude-code-chat.js");
    const run: RunProcess = async () => ({ code: 0, stdout: JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: false, result: "", num_turns: 2 }), stderr: "", timedOut: false });
    const route = agentAsChat(claudeCodeRoute({ name: "s", account: "subscription", model: "haiku", auth: { kind: "subscription" }, run }));
    await expect(route.chat({ messages: [{ role: "user", content: "x" }] })).rejects.toThrow(/did not finish \(error_max_turns\)/);
  });
});

describe("routes from the environment", () => {
  it("builds each stage's chain from the keys that are set: OpenRouter Haiku first, the subscription behind it, no Nemotron", () => {
    const { router, describeRoutes } = modelRouterFromEnv({ OPENROUTER_API_KEY: "or", NVIDIA_API_KEY: "nv", HARNESS_SUBSCRIPTION: "claude-code" });
    expect(router).toBeInstanceOf(ModelRouter);
    expect(describeRoutes()).toEqual({
      discovery: ["openrouter/anthropic/claude-haiku-5.5", "subscription/claude-code-chat:haiku"],
      examiner: ["openrouter/anthropic/claude-haiku-5.5", "subscription/claude-code-chat:haiku"],
      reader: ["openrouter/anthropic/claude-haiku-5.5", "subscription/claude-code-chat:haiku"],
      implement: ["openrouter/claude-code:anthropic/claude-haiku-5.5", "subscription/claude-code:haiku", "subscription/claude-code:sonnet"],
      change_edit: ["openrouter/claude-code:anthropic/claude-haiku-5.5", "subscription/claude-code:haiku"],
    });
  });

  it("turns Haiku's adaptive reasoning off on every OpenRouter chat stage (Larkspur attempt 3: the mold reply was 0 chars after 6000 tokens out)", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0 } }), { status: 200 });
    });
    try {
      const { router } = modelRouterFromEnv({ OPENROUTER_API_KEY: "or" });
      for (const stage of ["discovery", "examiner", "reader"]) await router.chat(stage, { messages: [{ role: "user", content: "hi" }] });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sent).toHaveLength(3);
    for (const body of sent) expect(body).toMatchObject({ reasoning: { enabled: false }, usage: { include: true } });
  });

  it("leaves out routes whose key is missing", () => {
    const { describeRoutes } = modelRouterFromEnv({ OPENROUTER_API_KEY: "or" });
    expect(describeRoutes()).toMatchObject({ discovery: ["openrouter/anthropic/claude-haiku-5.5"], implement: ["openrouter/claude-code:anthropic/claude-haiku-5.5"] });
    // Without the OpenRouter key, every stage falls to the subscription.
    expect(modelRouterFromEnv({ HARNESS_SUBSCRIPTION: "claude-code" }).describeRoutes()).toMatchObject({ reader: ["subscription/claude-code-chat:haiku"], implement: ["subscription/claude-code:haiku", "subscription/claude-code:sonnet"] });
  });

  it("lets a stage's chain be set in configuration", () => {
    const { describeRoutes } = modelRouterFromEnv({
      OPENROUTER_API_KEY: "or",
      HARNESS_SUBSCRIPTION: "claude-code",
      MODEL_ROUTES_DISCOVERY: "openrouter:anthropic/claude-haiku-5.5",
      MODEL_ROUTES_IMPLEMENT: "claude-code-openrouter:anthropic/claude-haiku-5.5, claude-code-subscription:haiku",
    });
    expect(describeRoutes()).toMatchObject({
      discovery: ["openrouter/anthropic/claude-haiku-5.5"],
      implement: ["openrouter/claude-code:anthropic/claude-haiku-5.5", "subscription/claude-code:haiku"],
    });
  });

  it("caps the subscription and OpenRouter accounts", () => {
    const { budget } = modelRouterFromEnv({ OPENROUTER_API_KEY: "or", HARNESS_SUBSCRIPTION: "claude-code", SUBSCRIPTION_CAP_USD: "4", OPENROUTER_CAP_USD: "2.5" });
    expect(budget.check("subscription")).toEqual({ ok: true, remainingUsd: 4 });
    expect(budget.check("openrouter")).toEqual({ ok: true, remainingUsd: 2.5 });
  });
});
