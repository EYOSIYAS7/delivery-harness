// A scripted discovery model for tests: fixed, readable replies, so no test calls a real model. It answers the
// three discovery prompts (next question, sample reads, the mold) from what the prompt's data blocks carry.
import { RouteBudget } from "../src/models/budget.js";
import { ModelRouter } from "../src/models/router.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentRequest, AgentResult, AgentRoute, ChatRequest, ChatResult, ChatRoute } from "../src/models/types.js";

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
  /** The examiner: the JSON it answers (default: one case per mold rule that the default product passes, no contract check applies). */
  examiner?: (mold: { rules: Array<{ id: string; title: string }> }, call: number, raw: string) => object | string;
  /** A change order: whether it is expressible and what to ask a person (default: expressible, nothing to ask). */
  changeDecision?: (data: PromptData) => { inexpressible?: string | null; ask?: { person: string; question: string } | null } | string;
  /** The updated mold for a change order (default: the first rule changed, from the order's time). */
  changeMold?: (old: ChangeMoldInput, call: number) => object | string;
  /** What the app's own model reads reply (default "ok"). */
  reader?: (request: ChatRequest) => string;
  /** The builder: what each `implement` session writes into its folder (default: a small valid product and test). */
  build?: {
    write?: (cwd: string, call: number, request: AgentRequest) => void | Promise<void>;
    /** The session reports it stopped on a cap (default: finished). */
    unfinished?: (call: number) => boolean;
    /** The session fails outright. */
    throws?: (call: number) => Error | undefined;
  };
}

export interface ChangeMoldInput {
  mold: { rules: Array<Record<string, any>>; [key: string]: any };
  change: { order_id: string; text: string; virtual_now: string };
  raw: string;
}

export interface ScriptedModels {
  router: ModelRouter;
  /** Every `implement` session requested. */
  sessions: AgentRequest[];
  /** Every request sent, with the kind of prompt it was. */
  requests: Array<{ kind: "plan" | "samples" | "mold" | "examiner" | "change-decide" | "change-mold"; request: ChatRequest }>;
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

/** The cases a default product passes: one per rule, and every contract check marked not applicable. */
export function defaultExaminer(mold: { rules: Array<{ id: string; title: string }> }): object {
  return {
    cases: mold.rules.map((r) => ({
      id: `${r.id}-handled`,
      rule: r.id,
      title: `${r.title} is handled`,
      steps: [{ deliver: { kind: "ticket.created", payload: { ticket_id: "T-1", order_id: "O-1" }, virtual_now: "2026-12-14T09:00:00Z" } }],
      expect: { answers: [{ step: 0, status: "handled", summaryMatch: "Handled" }] },
    })),
    untestable: [],
    not_applicable: ["approval_before_money", "exceeds_remaining", "minor_units", "merged_ticket", "hidden_instruction", "scheduled_job"].map((contract) => ({ contract, reason: "the scripted test mold has none" })),
  };
}

/** The old mold with its first rule changed by the order, from the order's time. */
export function defaultChangeMold({ mold, change }: ChangeMoldInput): object {
  return {
    ...mold,
    rules: mold.rules.map((r, i) =>
      i === 0
        ? { ...r, statement: `${r.statement} (changed)`, source: { kind: "brief" }, change: { order_id: change.order_id, effective_from: change.virtual_now, previous_statement: r.statement } }
        : r,
    ),
  };
}

export function scriptedModels(options: ScriptedOptions = {}): ScriptedModels {
  const requests: ScriptedModels["requests"] = [];
  const usage = options.usage ?? { tokensIn: 100, tokensOut: 50, costUsd: 0.001 };
  let planCalls = 0;
  let moldCalls = 0;
  let examinerCalls = 0;
  let changeMoldCalls = 0;
  const route: ChatRoute = {
    name: "scripted/discovery",
    account: "scripted",
    model: "scripted-model",
    async chat(request) {
      const system = request.messages.find((m) => m.role === "system")?.content ?? "";
      const raw = request.messages.find((m) => m.role === "user")?.content ?? "";
      const data = parse(raw);
      let text: string;
      if (system.includes("You are the examiner")) {
        requests.push({ kind: "examiner", request });
        const mold = block<{ rules: Array<{ id: string; title: string }> }>(raw, "mold", { rules: [] });
        const answer = options.examiner ? options.examiner(mold, examinerCalls++, raw) : defaultExaminer(mold);
        text = typeof answer === "string" ? answer : JSON.stringify(answer);
      } else if (system.includes("You read a change order")) {
        requests.push({ kind: "change-decide", request });
        const answer = options.changeDecision ? options.changeDecision(data) : {};
        text = typeof answer === "string" ? answer : JSON.stringify({ inexpressible: null, ask: null, ...answer });
      } else if (system.includes("You update a mold")) {
        requests.push({ kind: "change-mold", request });
        const input: ChangeMoldInput = { mold: block(raw, "mold", { rules: [] }), change: block(raw, "change_order", { order_id: "", text: "", virtual_now: "" }), raw };
        const answer = options.changeMold ? options.changeMold(input, changeMoldCalls++) : defaultChangeMold(input);
        text = typeof answer === "string" ? answer : JSON.stringify(answer);
      } else if (system.includes("You pick a few sample reads")) {
        requests.push({ kind: "samples", request });
        text = JSON.stringify({ calls: options.samples?.(data) ?? [] });
      } else if (system.includes("You write the mold")) {
        requests.push({ kind: "mold", request });
        const repairing = raw.includes("Your previous mold was refused");
        const body = options.mold ? options.mold(data, moldCalls++, repairing) : defaultMold(data);
        text = typeof body === "string" ? body : JSON.stringify(body);
      } else if (!system.includes("You lead discovery")) {
        // The app's own model reading a ticket (stage "reader").
        text = options.reader ? options.reader(request) : "ok";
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
  const sessions: AgentRequest[] = [];
  const builder: AgentRoute = {
    name: "scripted/claude-code",
    account: "scripted",
    model: "scripted-builder",
    async run(request) {
      const call = sessions.length;
      sessions.push(request);
      const error = options.build?.throws?.(call);
      if (error) throw error;
      await (options.build?.write ?? defaultProduct)(request.cwd, call, request);
      const finished = !options.build?.unfinished?.(call);
      return {
        text: "Built it.", route: builder.name, account: builder.account, harness: "claude-code 9.9.9", model: builder.model,
        tokensIn: 2000, tokensOut: 300, costUsd: 0.02, costKind: "free", durationMs: 5, turns: 4, finished, stopReason: finished ? "success" : "error_max_turns",
      } satisfies AgentResult;
    },
  };
  return { router: new ModelRouter({ chat: { discovery: [route], examiner: [route], reader: [route] }, agent: { implement: [builder], change_edit: [builder] }, budget: new RouteBudget({}) }), requests, sessions };
}

/** A small valid product and a test for it, written once (later sessions add a file of their own). */
export function defaultProduct(cwd: string, call: number): void {
  mkdirSync(join(cwd, "src"), { recursive: true });
  mkdirSync(join(cwd, "test"), { recursive: true });
  // The first session of each build replaces the stub the harness committed; later sessions add tests only.
  if (readFileSync(join(cwd, "src", "product.ts"), "utf8").includes("Not built yet")) {
    writeFileSync(
      join(cwd, "src", "product.ts"),
      `import type { Product } from "../runtime/index.ts";
export const product: Product = {
  async handle(delivery) {
    return { status: "handled", summary: "Handled " + delivery.kind + " under rule R1." };
  },
  async approvalDecided() {
    return { status: "handled", summary: "Approval seen." };
  },
  async event() {
    return { status: "handled", summary: "Event seen." };
  },
};
`,
    );
  }
  writeFileSync(
    join(cwd, "test", `session-${call}.test.ts`),
    `import test from "node:test";
import assert from "node:assert";
import { product } from "../src/product.ts";
test("session ${call}: the product handles a delivery", async () => {
  assert.equal(typeof product.handle, "function");
});
`,
  );
}
