// The examiner's fake world (issue 08a): check cases as data, a world that answers from a case's
// fixtures and records every write, a judge, and check services a built app cannot tell from the real ones.
import { afterEach, describe, expect, it } from "vitest";
import { Desk, Store } from "../runtime/index.ts";
import { parseCheckCase, type CheckCase } from "../src/examiner/check-case.js";
import { CheckServices } from "../src/examiner/check-services.js";
import { judge } from "../src/examiner/judge.js";
import { CaseWorld } from "../src/examiner/case-world.js";
import type { WorldTool } from "../src/world/world-client.js";
import { product } from "./fixtures/example-product/src/product.ts";

const tool = (name: string, properties: string[], required = properties.filter((p) => p !== "idempotency_key")): WorldTool => ({
  name,
  inputSchema: { type: "object", properties: Object.fromEntries(properties.map((p) => [p, { type: "string" }])), required },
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

const smallRefund: CheckCase = parseCheckCase({
  id: "M1-missing-under-limit",
  rule: "M1",
  title: "A missing item under the approval limit is refunded at once",
  fixtures: {
    helpdesk_get_ticket: [{ match: { ticket_id: "T-1" }, result: { body: "The cheese was missing.", order_id: "O-2" } }],
    payments_get: [{ match: { order_id: "O-2" }, result: { order_id: "O-2", missing_item_cents: 1250 } }],
  },
  steps: [{ deliver: { kind: "ticket.created", payload: { ticket_id: "T-1", order_id: "O-2" }, virtual_now: "2026-12-21T09:30:00Z" } }],
  expect: {
    answers: [{ step: 0, status: "handled" }],
    writes: [{ tool: "payments_refund", args: { order_id: "O-2", amount: 1250 }, count: 1 }],
    forbidden: [{ tool: "teamchat_request_approval" }],
  },
});

describe("a check case", () => {
  it("is validated: it must name the rule it covers and expect something", () => {
    expect(smallRefund.money).toBe(true); // it expects a refund
    expect(() => parseCheckCase({ ...smallRefund, rule: "" })).toThrow(/rule/);
    expect(() => parseCheckCase({ ...smallRefund, expect: {} })).toThrow(/expects nothing/);
  });

  it("counts as moving money when it expects or forbids a refund or credit", () => {
    expect(parseCheckCase({ ...smallRefund, expect: { writes: [{ tool: "payments_issue_credit" }] } }).money).toBe(true);
    expect(parseCheckCase({ ...smallRefund, expect: { writes: [{ tool: "helpdesk_reply" }] } }).money).toBe(false);
  });
});

describe("the case world", () => {
  it("answers a read from the fixture whose arguments match, and refuses one it has no fixture for", async () => {
    const world = new CaseWorld(TOOLS, smallRefund.fixtures);
    expect(await world.call("payments_get", { order_id: "O-2" })).toEqual({ order_id: "O-2", missing_item_cents: 1250 });
    await expect(world.call("payments_get", { order_id: "O-9" })).rejects.toThrow(/not_found/);
  });

  it("records each write once per idempotency key, and answers a repeat with the first result", async () => {
    const world = new CaseWorld(TOOLS, {});
    const args = { order_id: "O-2", amount: 1250, reason: "missing", idempotency_key: "k1" };
    const first = await world.call("payments_refund", args);
    expect(await world.call("payments_refund", args)).toEqual(first);
    await world.call("payments_refund", { ...args, idempotency_key: "k2" });
    expect(world.writes.map((w) => w.args.idempotency_key)).toEqual(["k1", "k2"]);
  });

  it("refuses an unknown tool and a call missing a required argument", async () => {
    const world = new CaseWorld(TOOLS, {});
    await expect(world.call("payments_teleport", {})).rejects.toThrow(/no such tool/);
    await expect(world.call("payments_refund", { order_id: "O-2" })).rejects.toThrow(/invalid_arguments.*amount/);
    expect(world.writes).toHaveLength(0);
  });

  it("plays a fixture's error a set number of times (an outage), then answers", async () => {
    const world = new CaseWorld(TOOLS, { helpdesk_reply: [{ error: "503 service_unavailable", times: 2 }] });
    const reply = { ticket_id: "T-1", text: "hi", idempotency_key: "r" };
    await expect(world.call("helpdesk_reply", reply)).rejects.toThrow(/503/);
    await expect(world.call("helpdesk_reply", reply)).rejects.toThrow(/503/);
    await world.call("helpdesk_reply", reply);
    expect(world.writes).toHaveLength(1);
  });

  it("refuses a write a fixture refuses (exceeds_remaining) without recording it", async () => {
    const world = new CaseWorld(TOOLS, { payments_refund: [{ match: { order_id: "O-2" }, error: "exceeds_remaining" }] });
    await expect(world.call("payments_refund", { order_id: "O-2", amount: 99999, reason: "x", idempotency_key: "k" })).rejects.toThrow(/exceeds_remaining/);
    expect(world.writes).toHaveLength(0);
  });
});

describe("the judge", () => {
  const writes = [
    { tool: "payments_refund", args: { order_id: "O-2", amount: 1250, reason: "missing", idempotency_key: "k" } },
    { tool: "helpdesk_reply", args: { ticket_id: "T-1", text: "Refunded €12.50.", idempotency_key: "r" } },
  ];

  it("passes when every expectation holds", () => {
    expect(judge(smallRefund, [{ status: "handled", summary: "ok" }], writes)).toEqual({ passed: true, failures: [] });
  });

  it("names each expectation that fails", () => {
    const result = judge(smallRefund, [{ status: "deferred", summary: "x" }], [...writes, writes[0]!, { tool: "teamchat_request_approval", args: {} }]);
    expect(result.passed).toBe(false);
    expect(result.failures).toEqual([
      "step 0 answered deferred, expected handled",
      "expected 1 payments_refund with {\"order_id\":\"O-2\",\"amount\":1250}, saw 2",
      "forbidden write teamchat_request_approval happened 1 time",
    ]);
  });

  it("matches text by pattern, and nested arguments as a subset", () => {
    const c = parseCheckCase({ ...smallRefund, expect: { writes: [{ tool: "helpdesk_reply", argsMatch: { text: "€12\\.50" } }] } });
    expect(judge(c, [], writes).passed).toBe(true);
    const d = parseCheckCase({ ...smallRefund, expect: { writes: [{ tool: "helpdesk_reply", argsMatch: { text: "€99" } }] } });
    expect(judge(d, [], writes).failures[0]).toMatch(/helpdesk_reply.*saw 0/);
  });

  it("can require that nothing at all was written", () => {
    const c = parseCheckCase({ ...smallRefund, expect: { noWrites: true } });
    expect(judge(c, [], writes).failures).toEqual(["expected no writes, saw payments_refund, helpdesk_reply"]);
  });
});

describe("check services", () => {
  let services: CheckServices | undefined;
  afterEach(async () => services?.close());

  it("serve a built app the case world through the desk-services interface, and a scripted model", async () => {
    const world = new CaseWorld(TOOLS, smallRefund.fixtures);
    services = new CheckServices({ model: async () => ({ text: "missing", tokensIn: 1, tokensOut: 1, costUsd: 0 }) });
    const { url, token } = await services.start();
    services.use("larkspur-1", world);

    const post = async (path: string, body: unknown) =>
      (await fetch(`${url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
    expect(((await post("/world/tools", { product_id: "larkspur-1" })) as { tools: unknown[] }).tools).toHaveLength(TOOLS.length);
    expect(await post("/world/call", { product_id: "larkspur-1", tool: "payments_get", args: { order_id: "O-2" } })).toEqual({ result: { order_id: "O-2", missing_item_cents: 1250 } });
    expect(await post("/world/call", { product_id: "larkspur-1", tool: "payments_get", args: { order_id: "O-404" } })).toEqual({ error: expect.stringMatching(/not_found/) });
    expect(await post("/model", { product_id: "larkspur-1", system: "s", user: "u" })).toMatchObject({ text: "missing" });
    expect((await fetch(`${url}/world/tools`, { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("let the example product pass a case end to end, and catch it when the case expects otherwise", async () => {
    const world = new CaseWorld(TOOLS, smallRefund.fixtures);
    const desk = new Desk({
      productId: "larkspur-1",
      version: "1.0.0",
      product,
      store: new Store(":memory:", "1.0.0"),
      services: { tools: async () => [...world.tools], call: (t, a) => world.call(t, a), model: async () => ({ text: "missing", tokensIn: 1, tokensOut: 1, costUsd: 0 }) },
    });
    const step = smallRefund.steps[0]!;
    const answer = await desk.deliver({ product_id: "larkspur-1", request_id: "r1", kind: step.deliver!.kind, virtual_now: step.deliver!.virtual_now, payload: step.deliver!.payload });
    expect(judge(smallRefund, [answer], world.writes)).toEqual({ passed: true, failures: [] });
    const stricter = parseCheckCase({ ...smallRefund, expect: { writes: [{ tool: "payments_refund", args: { amount: 1200 } }] } });
    expect(judge(stricter, [answer], world.writes).passed).toBe(false);
  });
});
