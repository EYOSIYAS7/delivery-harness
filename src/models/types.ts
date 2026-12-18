/**
 * Model routes (issue 02, ADR 0010). Every model call the harness makes runs on a named route
 * (a model behind an account) and reports what it used, so each stage's ledger line can carry
 * harness, model, tokens, cost and the kind of cost.
 */

/**
 * `billed`: money actually charged (OpenRouter). `api_equivalent`: what the same use would cost on
 * the API, though nothing was charged (the Claude subscription). `free`: a free tier (NVIDIA).
 */
export type CostKind = "billed" | "api_equivalent" | "free";

export interface CallUsage {
  /** The route's name, e.g. `openrouter/anthropic/claude-sonnet-5.5`. */
  route: string;
  /** Whose budget it spends: `subscription`, `openrouter`, `nvidia`. */
  account: string;
  /** `chat-api`, or `claude-code <version>`. */
  harness: string;
  model: string;
  /** Every input token, cached or not. */
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  costKind: CostKind;
  durationMs: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface ChatResult extends CallUsage {
  text: string;
}

export interface ChatRoute {
  name: string;
  account: string;
  model: string;
  chat(request: ChatRequest): Promise<ChatResult>;
}

/** One headless coding-agent session in a folder. */
export interface AgentRequest {
  prompt: string;
  cwd: string;
  maxTurns: number;
  maxBudgetUsd: number;
  timeoutMs: number;
  /** Claude Code tool rules, e.g. `Read`, `Edit`, `Bash(npm test)`. Nothing else is allowed. */
  allowedTools: string[];
  appendSystemPrompt?: string;
}

export interface AgentResult extends CallUsage {
  text: string;
  turns: number;
  /** False when the session stopped on its turn or budget cap before it was done. */
  finished: boolean;
  /** Claude Code's result subtype: `success`, `error_max_turns`, `error_max_budget_usd`, … */
  stopReason: string;
}

export interface AgentRoute {
  name: string;
  account: string;
  model: string;
  run(request: AgentRequest): Promise<AgentResult>;
}

/** The route's account can pay for no more calls this run (a spent key, a reached usage limit). */
export class RouteExhaustedError extends Error {
  override name = "RouteExhaustedError";
}
