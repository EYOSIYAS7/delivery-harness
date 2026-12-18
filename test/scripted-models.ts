// A scripted discovery model for tests: fixed, readable replies, so no test calls a real model. It answers the
// three discovery prompts (next question, sample reads, the mold) from what the prompt's data blocks carry.
import { RouteBudget } from "../src/models/budget.js";
import { ModelRouter } from "../src/models/router.js";
import type { ChatRequest, ChatResult, ChatRoute } from "../src/models/types.js";

export interface PromptData {
  people: Array<{ id: string; name: string; role: string }>;
  conversation: Array<{ number: number; person: string; topic: string; question: string; answer: string }>;
  topics: unknown[];
  tools: Array<{ name: string; args: string[] }>;
  policyPages: Array<{ page_id: string; title: string }>;
  brief: string;
  /** The user prompt as sent. */
  raw: string;
}

export interface ScriptedPlan {
  topics?: Array<{ id: string; title: string; status: "open" | "answered" | "defaulted"; note: string }>;
  next: { person: string; topic: string; question: string } | null;
}

export interface ScriptedOptions {
  /** How many questions the default plan asks, round-robin over the people (default 2). */
  questions?: number;
  /** Replace the planner: given what the prompt carried and the call's index, answer a plan (or raw text). */
  plan?: (data: PromptData, call: number) => ScriptedPlan | string;
  /** Replace the sample picker. */
  samples?: (data: PromptData) => Array<{ tool: string; args: Record<string, unknown> }>;
  /** Replace the mold writer: given the prompt data, the call's index within mold calls, and the prompt's problem text (a repair). */
  mold?: (data: PromptData, call: number, repairing: boolean) => object | string;
  /** Tokens and cost each call reports. */
  usage?: { tokensIn: number; tokensOut: number; costUsd: number };
}

export interface ScriptedModels {
  router: ModelRouter;
  /** Every request sent, with the kind of prompt it was. */
  requests: Array<{ kind: "plan" | "samples" | "mold"; request: ChatRequest }>;
}

export function block<T>(raw: string, tag: string, fallback: T): T {
  const match = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(raw);
  return match ? (JSON.parse(match[1]!) as T) : fallback;
}

function parse(raw: string): PromptData {
  return {
    people: block(raw, "people", []),
    conversation: block(raw, "conversation", []),
    topics: block(raw, "topics", []),
    tools: block(raw, "tools", []),
    policyPages: block(raw, "policy_pages", []),
    brief: block(raw, "brief", ""),
    raw,
  };
}

/** A valid mold for the conversation so far: one rule per answer, one DEFAULT, the approval limit unstated. */
export function defaultMold(data: PromptData): object {
  const rules = data.conversation.map((e) => ({
    id: `R${e.number}`,
    title: e.topic,
    statement: `As ${e.person} said: ${e.answer.slice(0, 120)}`,
    source: { kind: "answer", answers: [{ person: e.person, question: e.number }] },
  }));
  rules.push({ id: "D1", title: "Anything nobody covered", statement: "Hand the ticket to a person.", source: { kind: "default", reason: "nobody was asked about it" } } as never);
  return {
    summary: "A desk that reads each ticket and acts under the rules below.",
    delivery_kinds: [{ kind: "ticket.created", payload_fields: ["ticket_id", "order_id"], description: "A new ticket." }],
    channels: [],
    approval: { limit_minor: null, currency: "EUR", rule: "Ask for approval above the limit.", source: { kind: "default", reason: "nobody gave a limit" } },
    time_zones: [],
    money: { unit: "minor", currency: "EUR", note: "Integer cents everywhere." },
    rules,
  };
}

export function scriptedModels(options: ScriptedOptions = {}): ScriptedModels {
  const requests: ScriptedModels["requests"] = [];
  const usage = options.usage ?? { tokensIn: 100, tokensOut: 50, costUsd: 0.001 };
  let planCalls = 0;
  let moldCalls = 0;
  const route: ChatRoute = {
    name: "scripted/discovery",
    account: "scripted",
    model: "scripted-model",
    async chat(request) {
      const system = request.messages.find((m) => m.role === "system")?.content ?? "";
      const raw = request.messages.find((m) => m.role === "user")?.content ?? "";
      const data = parse(raw);
      let text: string;
      if (system.includes("You pick a few sample reads")) {
        requests.push({ kind: "samples", request });
        text = JSON.stringify({ calls: options.samples?.(data) ?? [] });
      } else if (system.includes("You write the mold")) {
        requests.push({ kind: "mold", request });
        const repairing = raw.includes("Your previous mold was refused");
        const body = options.mold ? options.mold(data, moldCalls++, repairing) : defaultMold(data);
        text = typeof body === "string" ? body : JSON.stringify(body);
      } else {
        requests.push({ kind: "plan", request });
        const call = planCalls++;
        const total = options.questions ?? 2;
        const done = data.conversation.length >= total;
        const person = data.people[data.conversation.length % Math.max(1, data.people.length)]?.id ?? "nobody";
        const plan = options.plan
          ? options.plan(data, call)
          : ({
              topics: [{ id: "t1", title: "What goes to a person", status: done ? "answered" : "open", note: "" }],
              next: done ? null : { person, topic: "t1", question: `Question ${data.conversation.length + 1}: what should the app always hand to a person?` },
            } satisfies ScriptedPlan);
        text = typeof plan === "string" ? plan : JSON.stringify({ topics: plan.topics ?? [], next: plan.next });
      }
      return { text, route: route.name, account: route.account, harness: "chat-api", model: route.model, ...usage, costKind: "free", durationMs: 1 } satisfies ChatResult;
    },
  };
  return { router: new ModelRouter({ chat: { discovery: [route] }, agent: {}, budget: new RouteBudget({}) }), requests };
}
