import { execFileSync } from "node:child_process";
import { RouteBudget } from "./budget.js";
import { chatRoute } from "./chat-route.js";
import { claudeCodeRoute } from "./claude-code-route.js";
import { agentAsChat } from "./claude-code-chat.js";
import { ModelRouter } from "./router.js";
import { bwrapArgs, bwrapAvailable, secretFolders } from "./sandbox.js";
import { fileURLToPath } from "node:url";
import type { AgentRoute, ChatRoute } from "./types.js";

const OPENROUTER_URL = "https://openrouter.ai/api/v1";
/** Claude Code appends `/v1/messages` itself, so OpenRouter's Anthropic address has no `/v1`. */
const OPENROUTER_ANTHROPIC_URL = "https://openrouter.ai/api";
const NVIDIA_URL = "https://integrate.api.nvidia.com/v1";

/** OpenRouter's prices, USD per million tokens (docs/evidence/openrouter-prices-2026-12-18.json), for when an answer reports no cost. */
const OPENROUTER_PRICES: Record<string, { inPerMillion: number; outPerMillion: number }> = {
  "anthropic/claude-sonnet-5.5": { inPerMillion: 2, outPerMillion: 10 },
  "anthropic/claude-haiku-5.5": { inPerMillion: 0.1, outPerMillion: 0.5 },
  "anthropic/claude-opus-5.5": { inPerMillion: 4, outPerMillion: 20 },
};

export const CHAT_STAGES = ["discovery", "examiner", "reader"] as const;
export const AGENT_STAGES = ["implement", "change_edit"] as const;

/** Each stage's routes, first choice first (spec "Model routing"); `MODEL_ROUTES_<STAGE>` replaces a chain. */
const DEFAULT_CHAINS: Record<(typeof CHAT_STAGES)[number] | (typeof AGENT_STAGES)[number], string> = {
  // Nemotron was dropped on Dec 19 (malformed JSON, failed lookups, 6.5-minute answers on real runs). The examiner is now
  // the builder's family (Haiku); its checks are still kept from the builder (CLAIMS.md). The subscription stands behind
  // OpenRouter for every stage, so a spent key does not stop a run.
  discovery: "openrouter:anthropic/claude-haiku-5.5, claude-code-subscription:haiku",
  examiner: "openrouter:anthropic/claude-haiku-5.5, claude-code-subscription:haiku",
  reader: "openrouter:anthropic/claude-haiku-5.5, claude-code-subscription:haiku",
  implement: "claude-code-openrouter:anthropic/claude-haiku-5.5, claude-code-subscription:haiku, claude-code-subscription:sonnet",
  change_edit: "claude-code-openrouter:anthropic/claude-haiku-5.5, claude-code-subscription:haiku",
};

/**
 * Caps when none is set. OpenRouter: the course key's $3 less a margin. Subscription (a fallback only):
 * a conservative API-equivalent figure until it is calibrated against `/usage` to equal 12% of the weekly limit.
 */
const DEFAULT_OPENROUTER_CAP_USD = 2.75;
const DEFAULT_SUBSCRIPTION_CAP_USD = 1.5;

export interface ModelRoutesFromEnv {
  router: ModelRouter;
  budget: RouteBudget;
  /** Each stage's route names in order, for `describe`, the README and the ledger. */
  describeRoutes(): Record<string, string[]>;
}

/**
 * The model routes the keys in the environment allow: OpenRouter (`OPENROUTER_API_KEY`), NVIDIA
 * (`NVIDIA_API_KEY`), and Claude Code on the developer's subscription (`HARNESS_SUBSCRIPTION=claude-code`).
 * A route whose key is missing is left out of every chain.
 */
export function modelRouterFromEnv(
  env: Record<string, string | undefined>,
  options: { spentSoFar?: Record<string, number>; log?: (line: string) => void; claudeVersion?: string } = {},
): ModelRoutesFromEnv {
  const subscription = env.HARNESS_SUBSCRIPTION === "claude-code";
  // Builder sessions run inside bubblewrap unless switched off (HARNESS_SANDBOX=off) or it is not installed.
  const sandbox =
    env.HARNESS_SANDBOX !== "off" && bwrapAvailable()
      ? (cwd: string) => bwrapArgs(cwd, { hide: [fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, ""), ...secretFolders()], network: true })
      : undefined;
  let version = options.claudeVersion;
  const claudeVersion = () => (version ??= env.HARNESS_CLAUDE_VERSION ?? readClaudeVersion());

  function chat(spec: string): ChatRoute | undefined {
    const [account, model] = splitSpec(spec);
    if (account === "openrouter" && env.OPENROUTER_API_KEY) {
      const price = OPENROUTER_PRICES[model];
      return chatRoute({
        name: `openrouter/${model}`, account: "openrouter", baseUrl: OPENROUTER_URL, apiKey: env.OPENROUTER_API_KEY, model,
        costKind: "billed",
        // Haiku 5.5 on OpenRouter reasons adaptively on hard prompts and the reasoning counts against max_tokens: on
        // Larkspur attempt 3 the mold reply was 0 chars after 6000 tokens out (attempt 2: cut at 3388 chars). Off, a
        // probe answered in 1626 visible tokens what took 3000 (1079 reasoning, cut off) with it on.
        extraBody: { usage: { include: true }, reasoning: { enabled: false } }, ...(price ? { pricing: price } : {}),
      });
    }
    if (account === "nvidia" && env.NVIDIA_API_KEY) {
      return chatRoute({
        name: `nvidia/${model}`, account: "nvidia", baseUrl: NVIDIA_URL, apiKey: env.NVIDIA_API_KEY, model,
        costKind: "free", extraBody: { chat_template_kwargs: { enable_thinking: false } },
      });
    }
    if (account === "claude-code-subscription") {
      return subscription ? agentAsChat(claudeCodeRoute({ name: `subscription/claude-code-chat:${model}`, account: "subscription", model, auth: { kind: "subscription" }, version: claudeVersion(), ...(sandbox ? { sandbox } : {}) })) : undefined;
    }
    if (account !== "openrouter" && account !== "nvidia") throw new Error(`unknown chat route account "${account}" in "${spec}"`);
    return undefined;
  }

  function agent(spec: string): AgentRoute | undefined {
    const [account, model] = splitSpec(spec);
    if (account === "claude-code-subscription" && subscription) {
      return claudeCodeRoute({ name: `subscription/claude-code:${model}`, account: "subscription", model, auth: { kind: "subscription" }, version: claudeVersion(), ...(sandbox ? { sandbox } : {}) });
    }
    if (account === "claude-code-openrouter" && env.OPENROUTER_API_KEY) {
      return claudeCodeRoute({
        name: `openrouter/claude-code:${model}`, account: "openrouter", model,
        auth: { kind: "api", baseUrl: OPENROUTER_ANTHROPIC_URL, apiKey: env.OPENROUTER_API_KEY }, version: claudeVersion(), ...(sandbox ? { sandbox } : {}),
      });
    }
    if (account !== "claude-code-subscription" && account !== "claude-code-openrouter") throw new Error(`unknown agent route account "${account}" in "${spec}"`);
    return undefined;
  }

  const chain = (stage: string) => (env[`MODEL_ROUTES_${stage.toUpperCase()}`] ?? DEFAULT_CHAINS[stage as keyof typeof DEFAULT_CHAINS]).split(",").map((s) => s.trim()).filter(Boolean);
  const chatChains = Object.fromEntries(CHAT_STAGES.map((stage) => [stage, chain(stage).map(chat).filter((r): r is ChatRoute => r !== undefined)]));
  const agentChains = Object.fromEntries(AGENT_STAGES.map((stage) => [stage, chain(stage).map(agent).filter((r): r is AgentRoute => r !== undefined)]));

  const caps: Record<string, number> = {};
  if (env.OPENROUTER_API_KEY) caps.openrouter = numberOr(env.OPENROUTER_CAP_USD, DEFAULT_OPENROUTER_CAP_USD);
  if (subscription) caps.subscription = numberOr(env.SUBSCRIPTION_CAP_USD, DEFAULT_SUBSCRIPTION_CAP_USD);
  const budget = new RouteBudget(caps, options.spentSoFar);

  return {
    router: new ModelRouter({ chat: chatChains, agent: agentChains, budget, ...(options.log ? { log: options.log } : {}) }),
    budget,
    describeRoutes: () =>
      Object.fromEntries([...Object.entries(chatChains), ...Object.entries(agentChains)].map(([stage, routes]) => [stage, routes.map((r) => r.name)])),
  };
}

function splitSpec(spec: string): [string, string] {
  const at = spec.indexOf(":");
  if (at <= 0 || at === spec.length - 1) throw new Error(`a model route is "account:model", not "${spec}"`);
  return [spec.slice(0, at).trim(), spec.slice(at + 1).trim()];
}

function numberOr(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value && Number.isFinite(n) && n >= 0 ? n : fallback;
}

function readClaudeVersion(): string {
  try {
    return execFileSync("claude", ["--version"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim().split(/\s/)[0] ?? "unknown";
  } catch {
    return "unknown";
  }
}
