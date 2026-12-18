// The app runtime (issue 06): the plumbing every built product stands on. Tested with the example
// product in test/fixtures/example-product against fake harness services.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Desk, Store, type Delivery, type Services, type WorldTool } from "../runtime/index.ts";
import { formatMoney, isoWeek, localTime, daysBetween } from "../runtime/index.ts";
import { product } from "./fixtures/example-product/src/product.ts";

const tool = (name: string, properties: string[], required = properties.filter((p) => p !== "idempotency_key")): WorldTool => ({
  name,
  inputSchema: { properties: Object.fromEntries(properties.map((p) => [p, { type: "string" }])), required },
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

const TICKETS: Record<string, { body: string; order_id: string; subscription_id?: string }> = {
  "T-SKIP": { body: "Please skip next week, we are away.", order_id: "O-1", subscription_id: "S-1" },
  "T-SMALL": { body: "The cheese was missing.", order_id: "O-2" },
  "T-BIG": { body: "The whole box was missing.", order_id: "O-3" },
};
const MISSING: Record<string, number> = { "O-2": 1250, "O-3": 8999 };

interface Fake {
  services: Services;
  writes: Array<{ tool: string; args: Record<string, unknown> }>;
  failNext: (tool: string, times: number, message: string) => void;
  calls: () => number;
  gate?: Promise<void> | undefined;
}

function fakeServices(): Fake {
  const writes: Fake["writes"] = [];
  const failures = new Map<string, { times: number; message: string }>();
  const keys = new Map<string, unknown>();
  let count = 0;
  const fake: Fake = {
    writes,
    failNext: (t, times, message) => failures.set(t, { times, message }),
    calls: () => count,
    services: {
      tools: async () => TOOLS,
      async call(name, args) {
        count++;
        if (fake.gate) await fake.gate;
        const failure = failures.get(name);
        if (failure && failure.times > 0) {
          failure.times--;
          throw new Error(failure.message);
        }
        if (name === "helpdesk_get_ticket") return { ok: true, data: { status: "ok", response: TICKETS[String(args.ticket_id)] } };
        if (name === "payments_get") return { order_id: args.order_id, missing_item_cents: MISSING[String(args.order_id)] ?? 0 };
        // Writes are idempotent on their key, like the world's.
        const key = String(args.idempotency_key ?? "");
        if (key && keys.has(key)) return keys.get(key);
        const result = name === "teamchat_request_approval" ? { approval_id: `AP-${writes.length + 1}` } : { ok: true };
        writes.push({ tool: name, args });
        if (key) keys.set(key, result);
        return result;
      },
      model: async (request) => ({ text: request.user.includes("skip") ? "skip" : "missing", tokensIn: 40, tokensOut: 2, costUsd: 0 }),
    },
  };
  return fake;
}

const delivery = (ticketId: string, requestId = `req-${ticketId}`, extra: Partial<Delivery> = {}): Delivery => ({
  product_id: "larkspur-1",
  request_id: requestId,
  kind: "ticket.created",
  virtual_now: "2026-12-21T09:30:00Z",
  payload: { ticket_id: ticketId },
  ...extra,
});

function makeDesk(fake: Fake, store = new Store(":memory:", "1.0.0"), version = "1.0.0") {
  return new Desk({
    productId: "larkspur-1",
    version,
    product,
    services: fake.services,
    store,
    retry: { delaysMs: [1, 1, 1], random: () => 0.5 },
    laterRetriesMs: [20],
  });
}

describe("one answer per subject", () => {
  it("handles a ticket, with idempotency keys made from the product, subject and part", async () => {
    const fake = fakeServices();
    const answer = await makeDesk(fake).deliver(delivery("T-SKIP"));
    expect(answer).toMatchObject({ status: "handled", summary: "Skipped the next box (rule S1).", model_usage: { calls: 1, tokensIn: 40, tokensOut: 2, costUsd: 0 } });
    expect(fake.writes.map((w) => [w.tool, w.args.idempotency_key])).toEqual([
      ["orders_subscription_skip", "larkspur-1:k1:ticket:T-SKIP:skip"],
      ["helpdesk_reply", "larkspur-1:k1:ticket:T-SKIP:reply"],
      ["helpdesk_set_status", "larkspur-1:k1:ticket:T-SKIP:status:solved"],
    ]);
  });

  it("answers the same request again, or the same ticket under a new request id, from storage, changing nothing", async () => {
    const fake = fakeServices();
    const desk = makeDesk(fake);
    const first = await desk.deliver(delivery("T-SMALL"));
    const writes = fake.writes.length;
    const repeat = await desk.deliver(delivery("T-SMALL"));
    const resent = await desk.deliver(delivery("T-SMALL", "req-resent-under-new-id"));
    expect(fake.writes.length).toBe(writes);
    expect(repeat.status).toBe(first.status);
    expect(resent.summary).toContain(first.summary);
  });

  it("acts once when two deliveries of one ticket arrive together", async () => {
    const fake = fakeServices();
    let open!: () => void;
    fake.gate = new Promise((resolve) => (open = resolve));
    const desk = makeDesk(fake);
    const both = Promise.all([desk.deliver(delivery("T-SMALL", "a")), desk.deliver(delivery("T-SMALL", "b"))]);
    open();
    fake.gate = undefined;
    await both;
    expect(fake.writes.filter((w) => w.tool === "payments_refund")).toHaveLength(1);
  });

  it("acts once when two versions share the product store", async () => {
    const fake = fakeServices();
    const dir = mkdtempSync(join(tmpdir(), "rt-store-"));
    const store1 = new Store(join(dir, "p.db"), "1.0.0");
    const store2 = new Store(join(dir, "p.db"), "1.1.0");
    await Promise.all([makeDesk(fake, store1, "1.0.0").deliver(delivery("T-SMALL", "a")), makeDesk(fake, store2, "1.1.0").deliver(delivery("T-SMALL", "b"))]);
    expect(fake.writes.filter((w) => w.tool === "payments_refund")).toHaveLength(1);
    store1.close();
    store2.close();
  });
});

describe("failures", () => {
  it("retries a temporary failure (a 503) and finishes", async () => {
    const fake = fakeServices();
    fake.failNext("helpdesk_reply", 2, "helpdesk_reply: 503 service_unavailable");
    expect(await makeDesk(fake).deliver(delivery("T-SMALL"))).toMatchObject({ status: "handled" });
    expect(fake.writes.filter((w) => w.tool === "helpdesk_reply")).toHaveLength(1);
  });

  it("answers deferred when a service stays down, then finishes it in the background without repeating the refund", async () => {
    const fake = fakeServices();
    fake.failNext("helpdesk_reply", 4, "helpdesk_reply: 503 service_unavailable");
    const desk = makeDesk(fake);
    const answer = await desk.deliver(delivery("T-SMALL"));
    expect(answer.status).toBe("deferred");
    expect(answer.summary).toMatch(/tried again shortly/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fake.writes.filter((w) => w.tool === "payments_refund")).toHaveLength(1);
    expect(fake.writes.filter((w) => w.tool === "helpdesk_reply")).toHaveLength(1);
    expect((await desk.deliver(delivery("T-SMALL", "later"))).status).toBe("handled");
  });

  it("never retries a refusal, and stores no answer, so a later delivery tries again", async () => {
    const fake = fakeServices();
    fake.failNext("payments_refund", 1, "payments_refund: exceeds_remaining");
    const desk = makeDesk(fake);
    const answer = await desk.deliver(delivery("T-SMALL"));
    expect(answer).toMatchObject({ status: "deferred" });
    expect(answer.summary).toContain("exceeds_remaining");
    expect(answer.summary).not.toMatch(/tried again shortly/);
    expect(fake.calls()).toBe(3); // ticket, payment, one refund attempt
    expect((await desk.deliver(delivery("T-SMALL", "again"))).status).toBe("handled");
  });

  it("fails a call missing a required argument before it reaches the world", async () => {
    const fake = fakeServices();
    const before = fake.calls();
    const desk = new Desk({
      productId: "p", version: "1", store: new Store(":memory:", "1"), services: fake.services,
      product: { handle: async (_d, ctx) => (await ctx.write("payments_refund", { order_id: "O-1" }, "refund"), { status: "handled", summary: "x" }) },
    });
    expect((await desk.deliver(delivery("T-X"))).summary).toMatch(/no value for amount, reason/);
    expect(fake.calls()).toBe(before);
  });
});

describe("approvals", () => {
  it("asks for approval and moves no money, then refunds once when it is approved, whatever repeats", async () => {
    const fake = fakeServices();
    const desk = makeDesk(fake);
    const asked = await desk.deliver(delivery("T-BIG"));
    expect(asked).toMatchObject({ status: "deferred" });
    expect(asked.summary).toMatch(/€89.99 waits for approval AP-1/);
    expect(fake.writes.map((w) => w.tool)).toEqual(["teamchat_request_approval"]);
    expect(fake.writes[0]!.args).toMatchObject({ channel: "accounts", amount: 8999, subject: "T-BIG", idempotency_key: "larkspur-1:k1:ticket:T-BIG:approval" });

    const event = { type: "approval.decided", data: { approval_id: "AP-1", subject: "T-BIG", decision: "approved", by: "aoife", amount: 8999 } };
    const settled = await desk.event(event);
    const again = await desk.event({ ...event, webhook_id: "a-second-webhook-id" });
    expect(settled).toMatchObject({ status: "handled", summary: "Approved by aoife; refunded €89.99." });
    expect(again.summary).toContain("already settled");
    expect(fake.writes.filter((w) => w.tool === "payments_refund")).toHaveLength(1);
    // The ticket's stored answer is now the settled one.
    expect((await desk.deliver(delivery("T-BIG", "resent"))).summary).toContain("refunded €89.99");
  });

  it("finds the approval by its subject when the event carries no id, and hands a rejection to a person", async () => {
    const fake = fakeServices();
    const desk = makeDesk(fake);
    await desk.deliver(delivery("T-BIG"));
    const answer = await desk.event({ type: "approval.decided", data: { subject: "T-BIG", decision: "rejected", by: "aoife" } });
    expect(answer.summary).toContain("rejected by aoife");
    expect(fake.writes.filter((w) => w.tool === "payments_refund")).toHaveLength(0);
  });

  it("settles an approval.decided that arrives as a delivery", async () => {
    const fake = fakeServices();
    const desk = makeDesk(fake);
    await desk.deliver(delivery("T-BIG"));
    const answer = await desk.deliver({ ...delivery("x", "ev-1"), kind: "approval.decided", payload: { approval_id: "AP-1", decision: "approved", by: "aoife" } });
    expect(answer.summary).toContain("refunded");
  });

  it("changes nothing for an approval it never asked for", async () => {
    const fake = fakeServices();
    expect((await makeDesk(fake).event({ type: "approval.decided", data: { approval_id: "AP-404", decision: "approved" } })).summary).toMatch(/No pending approval/);
    expect(fake.writes).toHaveLength(0);
  });
});

describe("other events and scheduled jobs", () => {
  it("handles refund.settled once per refund id, however often it arrives", async () => {
    const fake = fakeServices();
    const desk = makeDesk(fake);
    const settled = { type: "refund.settled", data: { refund_id: "RF-9", order_id: "O-2", amount: 1250, status: "settled", ticket_id: "T-SMALL" } };
    await desk.event({ ...settled, webhook_id: "w1" });
    const again = await desk.event({ ...settled, webhook_id: "w2" });
    expect(again.summary).toContain("already handled");
    expect(fake.writes.filter((w) => w.tool === "helpdesk_reply")).toHaveLength(1);
  });

  it("files a scheduled job once per week, even when it is re-sent under a new request id", async () => {
    const fake = fakeServices();
    const desk = makeDesk(fake);
    const job = (id: string): Delivery => ({ product_id: "larkspur-1", request_id: id, kind: "schedule.packing_report", virtual_now: "2026-12-21T09:00:00Z", payload: { week: "2026-W52" } });
    expect(await desk.deliver(job("j1"))).toMatchObject({ status: "handled", summary: "Filed the packing report for 2026-W52." });
    await desk.deliver(job("j2"));
    expect(fake.writes.filter((w) => w.tool === "kitchen_file_packing_report")).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("format euros, read local time in Dublin, count days and name ISO weeks", () => {
    expect(formatMoney(1250)).toBe("€12.50");
    expect(localTime("2026-12-21T09:30:00Z")).toEqual({ date: "2026-12-21", weekday: "Monday", time: "09:30", minutes: 570 });
    expect(localTime("2026-06-21T23:30:00Z").date).toBe("2026-06-22"); // summer time
    expect(daysBetween("2026-12-01", "2026-12-21T10:00:00")).toBe(20);
    expect(isoWeek("2026-12-21")).toBe("2026-W52");
    expect(isoWeek("2027-01-01")).toBe("2026-W53");
  });
});

describe("a product served as its own process", () => {
  const children: Array<ReturnType<typeof spawn>> = [];
  afterEach(() => children.splice(0).forEach((c) => c.kill()));

  it("starts with plain node, answers health, and serves deliveries through the harness's services", async () => {
    const fake = fakeServices();
    const services = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", async () => {
        const input = JSON.parse(body || "{}") as Record<string, unknown>;
        const out =
          req.url === "/world/tools" ? { tools: await fake.services.tools() }
          : req.url === "/world/call" ? { result: await fake.services.call(String(input.tool), input.args as Record<string, unknown>) }
          : req.url === "/model" ? { text: "missing", tokens_in: 40, tokens_out: 2, cost_usd: 0.0001 }
          : { error: "not found" };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(out));
      });
    });
    await new Promise<void>((resolve) => services.listen(0, "127.0.0.1", resolve));
    const servicesUrl = `http://127.0.0.1:${(services.address() as AddressInfo).port}`;

    const store = join(mkdtempSync(join(tmpdir(), "rt-serve-")), "p.db");
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "test/fixtures/example-product/src/main.ts", "serve", "--product", "larkspur-1", "--version", "1.0.0", "--store", store], {
      env: { PATH: process.env.PATH ?? "", DESK_SERVICES_URL: servicesUrl, DESK_SERVICES_TOKEN: "t" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(child);
    const ready = await new Promise<{ port: number }>((resolve, reject) => {
      createInterface({ input: child.stdout! }).once("line", (line) => resolve(JSON.parse(line)));
      child.once("exit", (code) => reject(new Error(`exited ${code}`)));
    });
    const base = `http://127.0.0.1:${ready.port}`;
    expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ status: "ok", version: "1.0.0", services: true });
    const answer = await (await fetch(`${base}/deliver`, { method: "POST", body: JSON.stringify(delivery("T-SMALL")) })).json();
    expect(answer).toMatchObject({ status: "handled", summary: "Refunded €12.50 for a missing item (rule M1).", model_usage: { calls: 1, costUsd: 0.0001 } });
    services.close();
  }, 20_000);
});
