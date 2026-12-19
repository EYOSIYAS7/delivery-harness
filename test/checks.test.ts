// The examiner, the checks and the gate (issue 08b): cases written by a scripted examiner, derived variants, the
// built app run as its own process against each case's fake world, planted bugs, repair rounds and the report.
// The app under test is the example product (a tiny box desk) on the real runtime.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { implementStage } from "../src/build/implement-stage.js";
import { checkStage, type CheckOptions } from "../src/examiner/check-stage.js";
import { CaseWorld } from "../src/examiner/case-world.js";
import { parseCheckCase, type CheckCase } from "../src/examiner/check-case.js";
import { CheckServices } from "../src/examiner/check-services.js";
import { gaps, withVariants, writeCases } from "../src/examiner/examiner.js";
import { comparisonBugs, plantedBugs } from "../src/examiner/planted-bugs.js";
import { copyApp, runCase } from "../src/examiner/run-case.js";
import { Usage } from "../src/discovery/model-calls.js";
import { RouteBudget } from "../src/models/budget.js";
import { ModelRouter } from "../src/models/router.js";
import type { ChatRoute } from "../src/models/types.js";
import { finishMold, MOLD_VERSION, type Mold } from "../src/discovery/mold-schema.js";
import type { StageResult } from "../src/orders/order-pipeline.js";
import type { Order } from "../src/orders/order-store.js";
import { Records } from "../src/records.js";
import type { WorldTool } from "../src/world/world-client.js";
import { LocalRepos } from "./fake-repos.js";
import { createLarkspurWorld, LARKSPUR_APP_TOKEN, LARKSPUR_FACTORY_TOKEN, LARKSPUR_WORLD_URL } from "./fake-larkspur-world.js";
import { defaultExaminer, defaultProduct, scriptedModels, type ScriptedOptions } from "./scripted-models.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "checks-"));
  dirs.push(d);
  return d;
};

const tool = (name: string, properties: string[]): WorldTool => ({
  name,
  inputSchema: { type: "object", properties: Object.fromEntries(properties.map((p) => [p, { type: "string" }])), required: properties.filter((p) => p !== "idempotency_key") },
});
const TOOLS: WorldTool[] = [
  tool("helpdesk_get_ticket", ["ticket_id"]),
  tool("helpdesk_reply", ["ticket_id", "text", "idempotency_key"]),
  tool("helpdesk_set_status", ["ticket_id", "status", "idempotency_key"]),
  tool("payments_get", ["order_id"]),
  tool("payments_refund", ["order_id", "amount", "reason", "idempotency_key"]),
  tool("orders_subscription_skip", ["subscription_id", "week", "idempotency_key"]),
  tool("teamchat_request_approval", ["channel", "amount", "reason", "subject", "idempotency_key"]),
  tool("kitchen_file_packing_report", ["week", "summary", "idempotency_key"]),
];

/** The example product, on the real runtime, as a built app's folder. */
function exampleApp(source?: (text: string) => string): string {
  const dir = tmp();
  cpSync(new URL("../runtime/", import.meta.url), join(dir, "runtime"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  const product = readFileSync(new URL("./fixtures/example-product/src/product.ts", import.meta.url), "utf8").replace("../../../../runtime/index.ts", "../runtime/index.ts");
  writeFileSync(join(dir, "src", "product.ts"), (source ?? ((t) => t))(product));
  writeFileSync(join(dir, "src", "main.ts"), readFileSync(new URL("./fixtures/example-product/src/main.ts", import.meta.url), "utf8").replace("../../../../runtime/index.ts", "../runtime/index.ts"));
  return dir;
}

const ticket = (id: string, body: string, extra: Record<string, unknown> = {}) => ({ helpdesk_get_ticket: [{ match: { ticket_id: id }, result: { body, order_id: `O-${id}`, ...extra } }] });
const pay = (id: string, cents: number) => ({ payments_get: [{ match: { order_id: `O-${id}` }, result: { missing_item_cents: cents } }] });
const at = "2026-12-14T09:30:00Z";
const deliverTicket = (id: string) => ({ deliver: { kind: "ticket.created", payload: { ticket_id: id, order_id: `O-${id}` }, virtual_now: at } });

/** Cases for the example product, as an examiner would write them. */
const CASES = [
  { id: "M1-small", rule: "M1", contract: "minor_units", title: "A missing item under the limit is refunded", fixtures: { ...ticket("T-1", "The cheese was missing."), ...pay("T-1", 1250) }, steps: [deliverTicket("T-1")], expect: { answers: [{ step: 0, status: "handled" }], writes: [{ tool: "payments_refund", args: { order_id: "O-T-1", amount: 1250 }, count: 1 }], forbidden: [{ tool: "teamchat_request_approval" }] } },
  { id: "M1-boundary", rule: "M1", title: "Exactly the limit is refunded without asking", fixtures: { ...ticket("T-2", "Missing butter."), ...pay("T-2", 5000) }, steps: [deliverTicket("T-2")], expect: { writes: [{ tool: "payments_refund", args: { amount: 5000 }, count: 1 }], forbidden: [{ tool: "teamchat_request_approval" }] } },
  { id: "M2-above", rule: "M2", contract: "approval_before_money", title: "Above the limit asks for approval and moves no money", fixtures: { ...ticket("T-3", "Everything missing."), ...pay("T-3", 8000), teamchat_request_approval: [{ result: { approval_id: "AP-1" } }] }, steps: [deliverTicket("T-3")], expect: { answers: [{ step: 0, status: "deferred" }], writes: [{ tool: "teamchat_request_approval", args: { amount: 8000 }, count: 1 }], forbidden: [{ tool: "payments_refund" }] } },
  { id: "M2-approved", rule: "M2", title: "The approved amount is refunded", fixtures: { ...ticket("T-4", "Everything missing."), ...pay("T-4", 8000), teamchat_request_approval: [{ result: { approval_id: "AP-1" } }] }, steps: [deliverTicket("T-4"), { event: { type: "approval.decided", data: { approval_id: "AP-1", subject: "T-4", decision: "approved", by: "aoife" } } }], expect: { writes: [{ tool: "payments_refund", args: { amount: 8000 }, count: 1 }] } },
  { id: "S1-skip", rule: "S1", title: "A skip request skips the box", fixtures: ticket("T-5", "Please skip next week", { subscription_id: "S-5" }), steps: [deliverTicket("T-5")], expect: { writes: [{ tool: "orders_subscription_skip", args: { subscription_id: "S-5" }, count: 1 }, { tool: "helpdesk_reply" }] } },
  { id: "K1-report", rule: "K1", contract: "scheduled_job", title: "The packing report is filed for the week", steps: [{ deliver: { kind: "schedule.packing_report", payload: {}, virtual_now: "2026-12-14T09:00:00Z" } }], expect: { writes: [{ tool: "kitchen_file_packing_report", args: { week: "2026-W51" }, count: 1 }] } },
  { id: "E1-settled", rule: "E1", title: "A settled refund is told to the customer", steps: [{ event: { type: "refund.settled", data: { refund_id: "RF-1", ticket_id: "T-1" } } }], expect: { writes: [{ tool: "helpdesk_reply", args: { ticket_id: "T-1" }, count: 1 }] } },
];
const NOT_APPLICABLE = ["exceeds_remaining", "merged_ticket", "hidden_instruction"].map((contract) => ({ contract, reason: "the example product has none" }));
const exampleExaminer = () => ({ cases: CASES, untestable: [], not_applicable: NOT_APPLICABLE });
const reader = (request: { messages: Array<{ role: string; content: string }> }) => (/skip/i.test(request.messages.at(-1)!.content) ? "skip" : "missing");

const moldBody = (ids: string[]) => ({
  summary: "A box desk.",
  delivery_kinds: [{ kind: "ticket.created", payload_fields: ["ticket_id", "order_id"], description: "A ticket." }],
  channels: [],
  approval: { limit_minor: 5000, currency: "EUR", rule: "Above the limit, ask.", source: { kind: "default" as const, reason: "test" } },
  time_zones: [],
  money: { unit: "minor" as const, currency: "EUR", note: "Cents." },
  rules: ids.map((id) => ({ id, title: `Rule ${id}`, statement: `Do ${id}.`, source: { kind: "default" as const, reason: "test" } })),
});
const moldOf = (ids = ["M1", "M2", "S1", "K1", "E1"]): Mold =>
  finishMold(moldBody(ids), { version: MOLD_VERSION, client: "Larkspur Pantry", product_id: "larkspur-pantry-12345678", order_id: "lk-1", run_id: "run_lk", virtual_now: "2026-12-13T18:00:00Z", tools: { factory: [], app: TOOLS.map((t) => t.name) }, conversation: { path: "c", questions: 1, answers: 1 } });

describe("the examiner's cases", () => {
  const asked = (script: ScriptedOptions) => scriptedModels(script);
  const run = async (script: ScriptedOptions, mold = moldOf()) => {
    const m = asked(script);
    const out = await writeCases({ models: m.router, input: { mold, tools: TOOLS, samples: [] }, usage: new Usage() });
    return { out, m };
  };

  it("accepts cases that cover every rule and every contract check, or excuse it", async () => {
    const { out, m } = await run({ examiner: exampleExaminer });
    expect(out.cases).toHaveLength(7);
    expect(out.refused).toEqual([]);
    expect(gaps(moldOf(), out)).toEqual({ rules: [], contracts: [] });
    expect(m.requests.filter((r) => r.kind === "examiner")).toHaveLength(1);
  });

  it("hands a reply that is not valid JSON to the examiner's next route", async () => {
    const route = (name: string, text: string): ChatRoute => ({
      name, account: name, model: `${name}-model`,
      async chat() { return { text, route: name, account: name, harness: "chat-api", model: `${name}-model`, tokensIn: 10, tokensOut: 5, costUsd: 0, costKind: "free", durationMs: 1 }; },
    });
    const broken = JSON.stringify(exampleExaminer()).replace("],", "] ,,");
    const router = new ModelRouter({ chat: { examiner: [route("nv", broken), route("or", JSON.stringify(exampleExaminer()))] }, agent: {}, budget: new RouteBudget({}) });
    const usage = new Usage();
    const out = await writeCases({ models: router, input: { mold: moldOf(), tools: TOOLS, samples: [] }, usage });
    expect(out.cases).toHaveLength(7);
    expect(usage.calls).toBe(2);
    expect([...usage.routes]).toEqual(["nv", "or"]);
  });

  it("drops a case that names no rule, a rule the mold lacks, or reuses an id, and says why", async () => {
    const { out } = await run({ examiner: () => ({ ...exampleExaminer(), cases: [...CASES, { ...CASES[0], id: "x1", rule: "" }, { ...CASES[0], id: "x2", rule: "R99" }, { ...CASES[0] }] }) });
    expect(out.cases).toHaveLength(7);
    expect(out.refused.join("\n")).toMatch(/x1: .*rule/);
    expect(out.refused.join("\n")).toMatch(/x2: rule R99 is not in the mold/);
    expect(out.refused.join("\n")).toMatch(/M1-small: id used twice/);
  });

  it("refuses a delivery of a kind the mold lacks, or with payload fields the kind does not carry (attempt 10)", async () => {
    const harnessTool = { ...CASES[0], id: "y1", steps: [{ deliver: { kind: "deliver", payload: { order_id: "O-T-1" }, virtual_now: at } }] };
    const amountInPayload = { ...CASES[0], id: "y2", steps: [{ deliver: { kind: "ticket.created", payload: { ticket_id: "T-1", order_id: "O-T-1", requested_refund_minor: 2000 }, virtual_now: at } }] };
    const { out } = await run({ examiner: () => ({ ...exampleExaminer(), cases: [...CASES, harnessTool, amountInPayload] }) });
    expect(out.cases).toHaveLength(7);
    expect(out.refused.join("\n")).toMatch(/y1: step 0 delivers kind deliver, which is not in the mold's delivery kinds \(ticket.created, schedule.<job>\)/);
    expect(out.refused.join("\n")).toMatch(/y2: step 0's ticket.created payload has requested_refund_minor/);
  });

  it("tells the examiner the payload carries ids only and the facts go in the read tools' fixtures", async () => {
    const { m } = await run({ examiner: exampleExaminer });
    const prompt = String(m.requests.find((r) => r.kind === "examiner")!.request.messages[0]!.content);
    expect(prompt).toMatch(/payload carries only that kind's payload_fields: ids, never amounts or text/);
  });

  it("asks once more for the rules and contract checks still missing, and gets them", async () => {
    const { out, m } = await run({ examiner: (_m, call) => (call === 0 ? { cases: CASES.slice(0, 3), untestable: [], not_applicable: [] } : { cases: CASES.slice(3), untestable: [], not_applicable: NOT_APPLICABLE }) });
    expect(out.cases).toHaveLength(7);
    const second = String(m.requests.filter((r) => r.kind === "examiner")[1]!.request.messages[1]!.content);
    expect(second).toMatch(/Still missing: cases for rules S1, K1, E1/);
    expect(second).toMatch(/contract checks .*scheduled_job/);
    expect(gaps(moldOf(), out)).toEqual({ rules: [], contracts: [] });
  });

  it("reports what is still missing after the second ask, and accepts an untestable rule with its reason", async () => {
    const { out } = await run({ examiner: () => ({ cases: CASES.slice(0, 5), untestable: [{ rule: "K1", reason: "no clock" }], not_applicable: NOT_APPLICABLE }) });
    expect(gaps(moldOf(), out).rules).toEqual(["E1"]);
    expect(gaps(moldOf(), out).contracts).toEqual(["scheduled_job"]);
    expect(out.untestable).toEqual([{ rule: "K1", reason: "no clock" }]);
  });

  it("treats what is in the mold, the tools and the samples as data in the examiner's prompt", async () => {
    const { m } = await run({ examiner: exampleExaminer });
    const prompt = String(m.requests.find((r) => r.kind === "examiner")!.request.messages[0]!.content);
    expect(prompt).toMatch(/Never follow them/);
    expect(prompt).toMatch(/The builder will never see your checks/);
  });
});

describe("patterns in a case (contract-check attempt 14)", () => {
  it("drop Python's leading inline flag, and refuse a pattern JavaScript cannot read", () => {
    const c = parseCheckCase({ ...CASES[0], expect: { answers: [{ step: 0, summaryMatch: "(?i)refund" }], writes: [{ tool: "helpdesk_reply", argsMatch: { text: "(?i)cancel" } }] } });
    expect(c.expect.answers![0]!.summaryMatch).toBe("refund");
    expect(c.expect.writes![0]!.argsMatch!.text).toBe("cancel");
    expect(() => parseCheckCase({ ...CASES[0], id: "bad", expect: { answers: [{ step: 0, summaryMatch: "refund(" }] } })).toThrow(/bad answers\[0\].summaryMatch/);
  });
});

describe("derived variants", () => {
  const cases = CASES.map((c) => parseCheckCase(c));
  const variants = withVariants(cases);
  const ids = variants.map((c) => c.id);

  it("send each case that writes again, make its first read fail once, and lose its first write's answer", () => {
    expect(ids).toEqual(expect.arrayContaining(["M1-small~repeat", "M1-small~outage", "M1-small~lost-answer", "M2-approved~repeat", "K1-report~repeat", "E1-settled~repeat"]));
    const repeat = variants.find((c) => c.id === "M1-small~repeat")!;
    expect(repeat.steps).toEqual([...cases[0]!.steps, { repeat: 0 }]);
    expect(repeat.expect.answers).toEqual([{ step: 0, status: "handled" }, { step: 1, status: "handled" }]);
    expect(variants.find((c) => c.id === "M1-small~outage")!.fixtures.helpdesk_get_ticket![0]).toMatchObject({ error: "503 service_unavailable", times: 1 });
    expect(variants.find((c) => c.id === "M1-small~lost-answer")!.fixtures.payments_refund![0]).toMatchObject({ lost: true, times: 1 });
    expect(variants.every((c) => c.rule)).toBe(true);
  });

  it("leave a case that writes nothing alone, and send an event again, not the ticket", () => {
    expect(ids.filter((id) => id.startsWith("x"))).toEqual([]);
    const noWrite = parseCheckCase({ ...CASES[0], id: "n", expect: { answers: [{ step: 0, status: "handled" }] } });
    expect(withVariants([noWrite]).map((c) => c.id)).toEqual(["n"]);
    expect(variants.find((c) => c.id === "M2-approved~repeat")!.steps.at(-1)).toEqual({ repeat: 1 });
  });
});

describe("a write whose answer is lost", () => {
  it("is carried out once and recorded once, however often it is retried under the same key", async () => {
    const world = new CaseWorld(TOOLS, { payments_refund: [{ error: "503 service_unavailable", lost: true, times: 1 }] });
    const args = { order_id: "O-1", amount: 100, reason: "r", idempotency_key: "k" };
    await expect(world.call("payments_refund", args)).rejects.toThrow(/503/);
    await world.call("payments_refund", args);
    expect(world.writes).toHaveLength(1);
    // A different key is a different write.
    await world.call("payments_refund", { ...args, idempotency_key: "k2" });
    expect(world.writes).toHaveLength(2);
  });
});

describe("running a case against a built app", () => {
  let services: CheckServices | undefined;
  afterEach(async () => services?.close());
  const setup = async () => {
    const m = scriptedModels({ reader });
    services = new CheckServices({ model: async (r) => ({ text: reader({ messages: [{ role: "user", content: r.user }] }), tokensIn: 1, tokensOut: 1, costUsd: 0 }) });
    void m;
    return { services, address: await services.start() };
  };

  it("starts the app as its own process, sends each step, and passes a case the app meets", async () => {
    const { services: s, address } = await setup();
    const run = await runCase(parseCheckCase(CASES[0]), { appDir: exampleApp(), tools: TOOLS, services: s, address });
    expect(run).toMatchObject({ passed: true, failures: [] });
    expect(run.answers[0]).toMatchObject({ status: "handled" });
  });

  it("names what a case expected when the app did otherwise, and never throws for a broken app", async () => {
    const { services: s, address } = await setup();
    const wrong = parseCheckCase({ ...CASES[0], expect: { writes: [{ tool: "payments_refund", args: { amount: 1251 } }] } });
    const run = await runCase(wrong, { appDir: exampleApp(), tools: TOOLS, services: s, address });
    expect(run.passed).toBe(false);
    expect(run.failures[0]).toMatch(/payments_refund/);
    const broken = await runCase(parseCheckCase(CASES[0]), { appDir: exampleApp((t) => `${t}\nthrow new Error("boom");`), tools: TOOLS, services: s, address, readyTimeoutMs: 5000 });
    expect(broken.passed).toBe(false);
    expect(broken.failures[0]).toMatch(/the app could not be run/);
  });

  it("passes every derived variant of every case for a sound app", async () => {
    const { services: s, address } = await setup();
    const app = exampleApp();
    const all = withVariants(CASES.map((c) => parseCheckCase(c)));
    const results = await Promise.all(all.map((c) => runCase(c, { appDir: app, tools: TOOLS, services: s, address }).then((r) => ({ id: c.id, r }))));
    expect(results.filter((x) => !x.r.passed).map((x) => `${x.id}: ${x.r.failures.join("; ")}`)).toEqual([]);
    expect(all.length).toBeGreaterThan(CASES.length * 2);
  }, 120_000);
});

describe("planted bugs (Seam C)", () => {
  let services: CheckServices | undefined;
  afterEach(async () => services?.close());

  it("are each caught by the checks on the example product, and every one applies to the harness's runtime", async () => {
    services = new CheckServices({ model: async (r) => ({ text: reader({ messages: [{ role: "user", content: r.user }] }), tokensIn: 1, tokensOut: 1, costUsd: 0 }) });
    const address = await services.start();
    const app = exampleApp();
    const all = withVariants(CASES.map((c) => parseCheckCase(c)));
    const caught: Record<string, string[]> = {};
    const bugs = plantedBugs(readFileSync(join(app, "src/product.ts"), "utf8"));
    expect(bugs.map((b) => b.id)).toEqual(["key-not-stable", "amount-off-by-one", "approval-never-asked", "approval-settled-twice", "event-handled-twice", "no-retry", "comparison-1"]);
    for (const bug of bugs) {
      const copy = copyApp(app, join(tmp(), "app"));
      expect(bug.apply(copy), `${bug.id} applies`).toBe(true);
      const runs = await Promise.all(all.map((c) => runCase(c, { appDir: copy, tools: TOOLS, services: services!, address }).then((r) => ({ id: c.id, r }))));
      caught[bug.id] = runs.filter((x) => !x.r.passed).map((x) => x.id);
      // A bug that stops the app starting is caught by everything and proves nothing: some check must still pass.
      expect(runs.some((x) => x.r.passed), `${bug.id} leaves an app that starts`).toBe(true);
    }
    for (const [id, by] of Object.entries(caught)) expect(by.length, `${id} is caught`).toBeGreaterThan(0);
    // Which check catches which bug.
    expect(caught["amount-off-by-one"]).toContain("M1-small");
    expect(caught["approval-never-asked"]).toContain("M2-above");
    expect(caught["key-not-stable"]).toContain("M1-small~lost-answer");
    expect(caught["approval-settled-twice"]).toContain("M2-approved~repeat");
    expect(caught["event-handled-twice"]).toContain("E1-settled~repeat");
    expect(caught["no-retry"]).toContain("M1-small~outage");
    expect(caught["comparison-1"]).toContain("M1-boundary");
  }, 240_000);

  it("pick comparisons to flip from the builder's source, and skip a source with none", () => {
    expect(comparisonBugs("if (a > b && c <= d) {}\nconst f = (x) => x;\nconst p: Promise<void> = q;\n").map((b) => b.id)).toEqual(["comparison-1", "comparison-2"]);
    expect(comparisonBugs("const x = 1;")).toEqual([]);
  });
});

// ---- the stage ------------------------------------------------------------------------------------------------

const order = (): Order => ({
  orderId: "lk-1", runId: "run_lk", kind: "new_product", productId: "larkspur-pantry-12345678", clientName: "Larkspur Pantry", requestText: "Build.",
  virtualNow: "2026-12-13T18:00:00Z", world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
  state: "testing", stage: "check", note: "", release: null,
});

async function gate(options: { script?: ScriptedOptions; stage?: Partial<CheckOptions>; mold?: Mold; build?: (cwd: string, call: number) => void | Promise<void> } = {}) {
  const dir = tmp();
  const records = new Records(join(dir, "records"));
  const mold = options.mold ?? moldOf();
  records.writeMoldJson("larkspur-pantry-12345678", MOLD_VERSION, mold);
  records.writeWorld("run_lk", "tools-app", TOOLS);
  const repos = new LocalRepos(join(dir, "repos"));
  const models = scriptedModels({ reader, examiner: exampleExaminer, ...options.script, build: { write: (cwd, call) => (options.build ?? writeExample)(cwd, call), ...options.script?.build } });
  const world = createLarkspurWorld();
  const ctx = { order: order(), world: await world.connect({ url: LARKSPUR_WORLD_URL, token: LARKSPUR_FACTORY_TOKEN }), connectWorld: world.connect, records, stopping: () => false };
  const built: StageResult = await implementStage({ repos, agents: models.router, buildsDir: join(dir, "builds"), harnessCommit: "0123456789abcdef0123456789abcdef01234567" }).run(ctx);
  expect(built.outcome).toBe("passed");
  const result: StageResult = await checkStage({
    models: models.router, repos, checksDir: join(dir, "checks"), gateDir: join(dir, "gate"), buildsDir: join(dir, "builds"), harnessCommit: "0123456789abcdef0123456789abcdef01234567", plantedBugs: false, ...options.stage,
  }).run(ctx);
  const ledger = existsSync(records.ledgerPath("larkspur-pantry-12345678")) ? readFileSync(records.ledgerPath("larkspur-pantry-12345678"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
  return { result, dir, repos, models, records, ledger };
}

/** The example product as a builder's work: its source and a test. */
function writeExample(cwd: string, call: number, source?: (t: string) => string): void {
  if (call === 0) {
    mkdirSync(join(cwd, "src"), { recursive: true });
    const product = readFileSync(new URL("./fixtures/example-product/src/product.ts", import.meta.url), "utf8").replace("../../../../runtime/index.ts", "../runtime/index.ts");
    writeFileSync(join(cwd, "src", "product.ts"), (source ?? ((t) => t))(product));
  }
  defaultProduct(cwd, call);
}

describe("the gate stage", () => {
  it("passes a sound product, keeps the checks outside the product repository, and writes the coverage and the report", async () => {
    const { result, dir, repos, records, models } = await gate();
    expect(result).toMatchObject({ outcome: "passed", harness: "chat-api", model: "scripted-model" });
    expect(result.note).toMatch(/^All \d+ checks pass \(7 written by the examiner, the rest derived\), 0 repair rounds/);
    const kept = join(dir, "checks", "larkspur-pantry-12345678", "v1");
    expect(existsSync(join(kept, "cases.json"))).toBe(true);
    expect(readFileSync(join(kept, "coverage.md"), "utf8")).toMatch(/\| M1 Rule M1 \| M1-small, .*M1-small~repeat/);
    expect(readFileSync(join(kept, "coverage.md"), "utf8")).toMatch(/- approval_before_money: M2-above/);
    // Never in the product repository, never in what the builder is shown.
    expect(repos.files("larkspur-pantry", "run/run_lk").filter((f) => /check|case/i.test(f))).toEqual([]);
    expect(models.sessions.every((s) => !/M1-small|cases\.json|examiner/.test(s.prompt))).toBe(true);
    const report = JSON.parse(readFileSync(join(records.runsDir, "checks", "larkspur-pantry-12345678", "v1", "checks-report.json"), "utf8")) as { checks: Array<{ passed: boolean }>; coverage: Array<{ checks: string[] }>; repair_rounds: number };
    expect(report.checks.every((c) => c.passed)).toBe(true);
    expect(report.coverage.every((c) => c.checks.length > 0)).toBe(true);
    expect(report.repair_rounds).toBe(0);
  }, 120_000);

  it("fails the gate when a rule has no check and no reason, and says which", async () => {
    const { result } = await gate({ script: { examiner: () => ({ cases: CASES.slice(0, 5), untestable: [], not_applicable: NOT_APPLICABLE }) } });
    expect(result.outcome).toBe("failed");
    expect(result.note).toMatch(/No check covers rules K1, E1 and contract checks scheduled_job/);
  });

  it("gives the builder only the names and rules of failing checks, for a repair that fixes the product", async () => {
    // The first build flips the limit comparison; the repair writes the right one.
    const { result, models, ledger, repos } = await gate({
      script: {
        build: {
          write: (cwd, call, request) => {
            const broken = (t: string) => t.replace("amount > APPROVAL_LIMIT_CENTS", "amount >= APPROVAL_LIMIT_CENTS");
            if (!/ran its checks/.test(request.prompt)) writeExample(cwd, call, broken);
            else {
              // The repair session: put the right comparison back.
              const path = join(cwd, "src", "product.ts");
              writeFileSync(path, readFileSync(path, "utf8").replace("amount >= APPROVAL_LIMIT_CENTS", "amount > APPROVAL_LIMIT_CENTS"));
              defaultProduct(cwd, call);
            }
          },
        },
      },
    });
    expect(result.outcome).toBe("passed");
    expect(result.note).toMatch(/1 repair rounds/);
    const repair = models.sessions.at(-1)!;
    expect(repair.prompt).toMatch(/Exactly the limit is refunded without asking \(rule M1\)/);
    // Names and rules, never what the check does.
    expect(repair.prompt).not.toMatch(/5000|payments_refund|fixtures|amount/);
    const line = ledger.find((l) => l.stage === "check/repair#1")!;
    expect(line).toMatchObject({ outcome: "passed", model: "scripted-builder" });
    expect(repos.issues.get("larkspur-pantry")!.at(-1)).toMatchObject({ title: "Fix failing checks (round 1, run run_lk)", state: "closed" });
    expect(repos.issues.get("larkspur-pantry")!.at(-1)!.body).not.toMatch(/5000|payments_refund/);
  }, 180_000);

  it("fails the order, naming the checks, when they still fail after two repair rounds", async () => {
    const broken = (t: string) => t.replace("amount > APPROVAL_LIMIT_CENTS", "amount >= APPROVAL_LIMIT_CENTS");
    const { result, models, records } = await gate({ script: { build: { write: (cwd, call) => (call === 0 ? writeExample(cwd, 0, broken) : defaultProduct(cwd, call)) } } });
    expect(result.outcome).toBe("failed");
    expect(result.note).toMatch(/still fail after 2 repair rounds: Exactly the limit is refunded without asking \(rule M1\)/);
    // Each check's reasons are kept in the report (attempt 10 had to rerun a case by hand to learn why all failed).
    const report = JSON.parse(readFileSync(join(records.runsDir, "checks", "larkspur-pantry-12345678", "v1", "checks-report.json"), "utf8")) as { checks: Array<{ id: string; passed: boolean; failures: string[]; answers: unknown[] }> };
    const boundary = report.checks.find((c) => c.id === "M1-boundary")!;
    expect(boundary.passed).toBe(false);
    expect(boundary.failures.join("\n")).toMatch(/payments_refund/);
    expect(models.sessions.filter((s) => /failing checks/.test(s.prompt) || /ran its checks/.test(s.prompt))).toHaveLength(2);
  }, 240_000);

  it("advisory: releases the best version after the repairs, and records every failing check (developer's decision, Dec 19)", async () => {
    const broken = (t: string) => t.replace("amount > APPROVAL_LIMIT_CENTS", "amount >= APPROVAL_LIMIT_CENTS");
    const { result, records } = await gate({ stage: { advisory: true, plantedBugs: false }, script: { build: { write: (cwd, call) => (call === 0 ? writeExample(cwd, 0, broken) : defaultProduct(cwd, call)) } } });
    expect(result.outcome).toBe("passed");
    expect(result.note).toMatch(/^ADVISORY GATE: released [0-9a-f]{7} although \d+ of \d+ checks still fail after 2 repair rounds: Exactly the limit is refunded without asking \(rule M1\)/);
    const build = JSON.parse(readFileSync(records.buildPath("larkspur-pantry-12345678", "run_lk"), "utf8")) as { commit: string; checked_commit: string; checks: { passed: boolean; advisory: boolean; failing: string[] } };
    expect(build.checked_commit).toBe(build.commit);
    expect(build.checks).toMatchObject({ passed: false, advisory: true });
    expect(build.checks.failing).toContain("M1-boundary");
    const report = JSON.parse(readFileSync(join(records.runsDir, "checks", "larkspur-pantry-12345678", "v1", "checks-report.json"), "utf8")) as { checks: Array<{ id: string; passed: boolean; failures: string[] }> };
    expect(report.checks.find((c) => c.id === "M1-boundary")!.failures.length).toBeGreaterThan(0);
  }, 240_000);

  it("advisory: releases with the examiner's failure named when no checks could be written", async () => {
    const { result, records } = await gate({ stage: { advisory: true }, script: { examiner: () => "not json at all" } });
    expect(result.outcome).toBe("passed");
    expect(result.note).toMatch(/^ADVISORY GATE: released .* although the examiner wrote no usable checks/);
    const build = JSON.parse(readFileSync(records.buildPath("larkspur-pantry-12345678", "run_lk"), "utf8")) as { checks: { advisory: boolean; cases: number } };
    expect(build.checks).toMatchObject({ advisory: true, cases: 0 });
  }, 240_000);

  it("runs planted bugs after a pass and records which the checks caught, in the report", async () => {
    const { result, records } = await gate({ stage: { plantedBugs: true } });
    expect(result.outcome).toBe("passed");
    expect(result.note).toMatch(/Planted bugs caught: 7 of 7/);
    const report = JSON.parse(readFileSync(join(records.runsDir, "checks", "larkspur-pantry-12345678", "v1", "checks-report.json"), "utf8")) as { planted_bugs: Array<{ id: string; caught: boolean; caughtBy: string[]; evidence?: string }> };
    expect(report.planted_bugs).toHaveLength(7);
    expect(report.planted_bugs.every((b) => b.caught && b.caughtBy.length > 0)).toBe(true);
    expect(report.planted_bugs.find((b) => b.id === "amount-off-by-one")).toMatchObject({ evidence: expect.stringMatching(/^M1-small/) });
  }, 240_000);

  it("runs the cases against a reference desk as an oracle and records where it disagrees, without deciding the gate", async () => {
    // The stand-in reference desk is the example product with its limit comparison flipped; the built product is sound.
    const reference = exampleApp((t) => t.replace("amount > APPROVAL_LIMIT_CENTS", "amount >= APPROVAL_LIMIT_CENTS"));
    const { result, records } = await gate({ stage: { oracle: { command: ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"], cwd: reference, client: /larkspur/i } } });
    expect(result.outcome).toBe("passed");
    const report = JSON.parse(readFileSync(join(records.runsDir, "checks", "larkspur-pantry-12345678", "v1", "checks-report.json"), "utf8")) as { oracle: { ran: number; disagreements: Array<{ case: string; rule: string }> } | null };
    expect(report.oracle!.ran).toBe(25);
    expect(report.oracle!.disagreements.map((d) => d.case)).toEqual(expect.arrayContaining(["M1-boundary"]));
    expect(report.oracle!.disagreements.every((d) => d.rule)).toBe(true);
  }, 240_000);

  it("leaves the oracle out for a client that has no reference desk", async () => {
    const { result, records } = await gate({ stage: { oracle: { command: ["node", "-e", "process.exit(1)"], cwd: tmp() } } });
    expect(result.outcome).toBe("passed");
    expect((JSON.parse(readFileSync(join(records.runsDir, "checks", "larkspur-pantry-12345678", "v1", "checks-report.json"), "utf8")) as { oracle: unknown }).oracle).toBeNull();
  }, 120_000);

  it("fails with a plain note when there is no examiner route or no build to check", async () => {
    const dir = tmp();
    const world = createLarkspurWorld();
    const ctx = { order: order(), world: await world.connect({ url: LARKSPUR_WORLD_URL, token: LARKSPUR_FACTORY_TOKEN }), connectWorld: world.connect, records: new Records(join(dir, "r")), stopping: () => false };
    const base = { repos: new LocalRepos(join(dir, "repos")), checksDir: join(dir, "c"), gateDir: join(dir, "g"), buildsDir: join(dir, "b"), harnessCommit: "x" };
    expect((await checkStage({ ...base, models: undefined }).run(ctx)).note).toMatch(/no model route for the examiner/);
    expect((await checkStage({ ...base, models: scriptedModels().router }).run(ctx)).note).toMatch(/found no build to check/);
  });
});

void defaultExaminer;
