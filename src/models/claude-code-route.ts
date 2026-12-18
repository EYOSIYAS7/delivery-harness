import { spawn } from "node:child_process";
import { RouteExhaustedError, type AgentResult, type AgentRoute } from "./types.js";

export type RunProcess = (
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; input: string; timeoutMs: number },
) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>;

export interface ClaudeCodeRouteOptions {
  name: string;
  account: string;
  /** A Claude Code model alias (`sonnet`, `haiku`) or, through OpenRouter, its id (`anthropic/claude-haiku-5.5`). */
  model: string;
  /**
   * `subscription`: the developer's Claude login, which `--bare` never reads, so sessions are kept lean
   * with other flags instead. `api`: an Anthropic-compatible address and key (OpenRouter), in bare mode.
   */
  auth: { kind: "subscription" } | { kind: "api"; baseUrl: string; apiKey: string };
  command?: string;
  version?: string;
  /** The environment the builder's would be taken from (default: this process's). */
  env?: Record<string, string | undefined>;
  run?: RunProcess;
  /** `bwrap` arguments (before `--`) that wrap each session, for the working folder it runs in. */
  sandbox?: (cwd: string) => string[];
}

/** The only variables a builder session gets: no world token, model key, relay key or GitHub key reaches it. */
const PASSED_ENV = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "SHELL", "TERM", "XDG_CONFIG_HOME"];

interface ClaudeResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  api_error_status?: number | null;
  result?: string;
  num_turns?: number;
  duration_ms?: number;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
}

/** Claude Code, run headless (`claude -p`) in a folder, with its tools allowlisted and its turns and dollars capped. */
export function claudeCodeRoute(options: ClaudeCodeRouteOptions): AgentRoute {
  const command = options.command ?? "claude";
  const run = options.run ?? runProcess;
  const harness = `claude-code ${options.version ?? "unknown"}`;
  const costKind = options.auth.kind === "subscription" ? "api_equivalent" : "billed";

  function environment(): Record<string, string> {
    const source = options.env ?? process.env;
    const env: Record<string, string> = {};
    for (const key of PASSED_ENV) {
      const value = source[key];
      if (value !== undefined) env[key] = value;
    }
    if (options.auth.kind === "api") {
      env.ANTHROPIC_BASE_URL = options.auth.baseUrl;
      env.ANTHROPIC_AUTH_TOKEN = options.auth.apiKey;
      env.ANTHROPIC_API_KEY = "";
    }
    return env;
  }

  return {
    name: options.name,
    account: options.account,
    model: options.model,
    async run(request) {
      const args = [
        "-p",
        "--output-format", "json",
        "--model", options.model,
        "--max-turns", String(request.maxTurns),
        "--max-budget-usd", String(Number(request.maxBudgetUsd.toFixed(4))),
        "--no-session-persistence",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--setting-sources", "project",
        "--allowedTools", request.allowedTools.join(","),
        ...(options.auth.kind === "api" ? ["--bare"] : []),
        ...(request.appendSystemPrompt ? ["--append-system-prompt", request.appendSystemPrompt] : []),
      ];
      const started = Date.now();
      const wrapped = options.sandbox ? { command: "bwrap", args: [...options.sandbox(request.cwd), "--", command, ...args] } : { command, args };
      const out = await run(wrapped.command, wrapped.args, { cwd: request.cwd, env: environment(), input: request.prompt, timeoutMs: request.timeoutMs });
      const parsed = parseResult(out.stdout);
      if (!parsed) {
        if (out.timedOut) throw new Error(`${options.name}: claude did not finish within ${request.timeoutMs / 1000} s`);
        throw new Error(`${options.name}: claude gave no result (exit ${out.code}): ${out.stderr.trim().split("\n").pop() ?? ""}`);
      }
      if (parsed.is_error && (parsed.api_error_status === 402 || parsed.api_error_status === 429 || /usage limit|credit|payment required/i.test(parsed.result ?? ""))) {
        throw new RouteExhaustedError(`${options.name}: ${(parsed.result ?? "").split("|")[0] || `HTTP ${parsed.api_error_status}`}`);
      }
      const usage = parsed.usage ?? {};
      const result: AgentResult = {
        text: parsed.result ?? "",
        route: options.name,
        account: options.account,
        harness,
        model: options.model,
        tokensIn: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
        tokensOut: usage.output_tokens ?? 0,
        costUsd: parsed.total_cost_usd ?? 0,
        costKind,
        durationMs: parsed.duration_ms ?? Date.now() - started,
        turns: parsed.num_turns ?? 0,
        finished: parsed.subtype === "success" && !parsed.is_error,
        stopReason: parsed.subtype ?? "unknown",
      };
      return result;
    },
  };
}

function parseResult(stdout: string): ClaudeResult | undefined {
  const trimmed = stdout.trim();
  const candidates = [trimmed, ...trimmed.split("\n").reverse()];
  for (const text of candidates) {
    if (!text.startsWith("{")) continue;
    try {
      const value = JSON.parse(text) as ClaudeResult;
      if (value.type === "result") return value;
    } catch {
      // not this line
    }
  }
  return undefined;
}

/** Run a command with its input on stdin, killing it at the timeout. */
export const runProcess: RunProcess = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4000)));
    child.on("error", (err) => (clearTimeout(timer), reject(err)));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, stdout, stderr, timedOut })));
    child.stdin.end(options.input);
  });
