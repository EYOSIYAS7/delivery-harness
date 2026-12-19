import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRoute, ChatRequest, ChatResult, ChatRoute } from "./types.js";

/**
 * A chat stage (discovery, examiner, reader) on Claude Code: one `claude -p` session with no tool allowed, in an empty
 * folder of its own. It is the subscription's fallback behind OpenRouter, so a spent key does not stop those stages.
 * The system message becomes the appended system prompt; the rest of the conversation is the prompt, by role.
 */
export function agentAsChat(agent: AgentRoute, options: { timeoutMs?: number; maxBudgetUsd?: number } = {}): ChatRoute {
  return {
    name: agent.name,
    account: agent.account,
    model: agent.model,
    async chat(request: ChatRequest): Promise<ChatResult> {
      const system = request.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const rest = request.messages.filter((m) => m.role !== "system");
      const prompt = rest.length === 1 && rest[0]!.role === "user" ? rest[0]!.content : rest.map((m) => `[${m.role}]\n${m.content}`).join("\n\n");
      const cwd = mkdtempSync(join(tmpdir(), "claude-chat-"));
      try {
        const out = await agent.run({
          prompt,
          cwd,
          maxTurns: 2,
          maxBudgetUsd: options.maxBudgetUsd ?? 0.5,
          timeoutMs: request.timeoutMs ?? options.timeoutMs ?? 180_000,
          allowedTools: [],
          ...(system ? { appendSystemPrompt: system } : {}),
        });
        if (!out.finished) throw new Error(`${agent.name}: the session did not finish (${out.stopReason})`);
        const { turns: _t, finished: _f, stopReason: _s, ...result } = out;
        return result;
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  };
}
