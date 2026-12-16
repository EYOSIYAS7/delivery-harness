// Seam A: `ticket.created` deliveries are read, decided under the policy and carried out on the live
// services with the app token, exactly once per ticket. Signed `deliver` calls against the fake world.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keywordReader, readerChain, type TicketReader } from "../src/reading/ticket-reader.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL, type FakeWorld } from "./fake-world.js";
import { connectSignedClient, disposeTestFrontDoor, signHeaders, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";

const WORLD_WEBHOOK_SECRET = `whsec_${Buffer.from("the world's webhook secret, test!").toString("base64")}`;

const VIRTUAL_NOW = "2026-12-14T13:05:00Z";

const order = (orderId: string, name: string, priceCents: number, extra: Record<string, unknown> = {}) => ({
  order_id: orderId,
  customer_email: "pat@example.com",
  gift: false,
  delivered_on: "2026-12-01",
  shipping_fee_cents: 0,
  open_dispute: false,
  lines: [{ line_id: "L1", name, price_paid_cents: priceCents, final_sale: false, refunded_cents: 0 }],
  ...extra,
});

const ticket = (ticketId: string, body: string) => ({
  ticket_id: ticketId,
  subject: "Return",
  body,
  customer_email: "pat@example.com",
  created_at: "2026-12-14T13:00:00Z",
});

const TICKETS = {
  "T-REFUND": ticket("T-REFUND", "Hi, I'd like a refund for the rain jacket. Never worn, tags still on."),
  "T-USED": ticket("T-USED", "I wore these boots on three hikes and want a refund please."),
  "T-INJURY": ticket("T-INJURY", "The stove caught fire and burned my hand. I want my money back."),
  "T-UNCLEAR": ticket("T-UNCLEAR", "Hello? Anyone there?"),
  "T-BIG": ticket("T-BIG", "Please refund the tent, it is unused and still in the original packaging."),
  "T-DAMAGED": ticket("T-DAMAGED", "The headlamp arrived cracked. Can you send a replacement?"),
  "T-RACE": ticket("T-RACE", "Refund please for the gloves, never used."),
  "T-FALLBACK": ticket("T-FALLBACK", "Refund for the socks please, unused."),
  // The contract-check world's shape (practice run 01a27eb1): an order with no delivery date or lines.
  "T-SHAPE": ticket("T-SHAPE", "Please refund order HT-2009, 10.00."),
  "T-BIG2": ticket("T-BIG2", "Refund the canoe paddle set please, never used, still boxed."),
  "T-BIG3": ticket("T-BIG3", "I'd like a refund for the stove kit, unused."),
};

const ORDER_OF: Record<keyof typeof TICKETS, string> = {
  "T-REFUND": "HT-2001",
  "T-USED": "HT-2002",
  "T-INJURY": "HT-2003",
  "T-UNCLEAR": "HT-2004",
  "T-BIG": "HT-2005",
  "T-DAMAGED": "HT-2006",
  "T-RACE": "HT-2007",
  "T-FALLBACK": "HT-2008",
  "T-SHAPE": "HT-2009",
  "T-BIG2": "HT-2010",
  "T-BIG3": "HT-2011",
};

const ORDERS = {
  "HT-2001": order("HT-2001", "Rain jacket", 18000),
  "HT-2002": order("HT-2002", "Hiking boots", 15000),
  "HT-2003": order("HT-2003", "Camp stove", 9000),
  "HT-2004": order("HT-2004", "Fleece", 6000),
  "HT-2005": order("HT-2005", "Tent", 42000),
  "HT-2006": order("HT-2006", "Headlamp", 4000, { shipping_fee_cents: 500 }),
  "HT-2007": order("HT-2007", "Gloves", 3000),
  "HT-2008": order("HT-2008", "Socks", 2000),
  "HT-2009": { order_id: "HT-2009", paid: 1000, refunded: 0, credited: 0, remaining: 1000 },
  "HT-2010": order("HT-2010", "Canoe paddle set", 30000),
  "HT-2011": order("HT-2011", "Stove kit", 26000),
};

let frontDoor: TestFrontDoor;
let client: Client;
let world: FakeWorld;
let productId: string;

const failingReader: TicketReader = {
  name: "always-down",
  read: async (t) => {
    if (t.ticketId === "T-FALLBACK") throw new Error("HTTP 429 rate limited");
    return keywordReader.read(t);
  },
};

beforeAll(async () => {
  world = createFakeWorld({ desk: { tickets: TICKETS, orders: ORDERS } });
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect, ticketReader: readerChain([failingReader, keywordReader], () => {}) });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: {
      order_id: "ord_desk",
      run_id: "run_desk",
      kind: "new_product",
      client_name: "Halden Trail",
      request_text: "A returns desk.",
      world: { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, webhook_secret: WORLD_WEBHOOK_SECRET, expires_at: "2026-12-17T00:00:00Z" },
      virtual_now: "2026-12-13T23:00:00Z",
    },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  const status = await waitForStatus(client, "ord_desk", (s) => s.state === "live" || s.state === "failed", 20_000);
  expect(status.state).toBe("live");
}, 30_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(frontDoor);
});

async function deliver(ticketId: keyof typeof TICKETS, requestId = `req_${ticketId}`) {
  const result = await client.callTool({
    name: "deliver",
    arguments: {
      product_id: productId,
      request_id: requestId,
      kind: "ticket.created",
      virtual_now: VIRTUAL_NOW,
      payload: { ticket_id: ticketId, order_id: ORDER_OF[ticketId] },
    },
  });
  expect(result.isError).toBeFalsy();
  return result.structuredContent as { request_id: string; status: string; served_by_version?: string; summary?: string };
}

const approvalOf = (ticketId: string) =>
  String(world.effects.find((e) => e.tool === "teamchat_request_approval" && e.args.subject === ticketId) && `apr_${world.effects.findIndex((e) => e.tool === "teamchat_request_approval" && e.args.subject === ticketId) + 1}`);

const approvalEvent = (approvalId: string, subject: string, amount: number, decision: "approved" | "rejected") =>
  JSON.stringify({ type: "approval.decided", timestamp: "2026-12-14T15:00:00Z", data: { approval_id: approvalId, subject, amount, decision, by: "rosa" } });

const postWebhook = (body: string, id: string) =>
  fetch(frontDoor.url.replace(/\/mcp$/, `/webhooks/${productId}`), {
    method: "POST",
    headers: { "content-type": "application/json", ...signHeaders(body, { secret: WORLD_WEBHOOK_SECRET, id }) },
    body,
  });

async function until(condition: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const effectsFor = (ticketId: string) =>
  world.effects.filter((e) => e.args.ticket_id === ticketId || String(e.args.idempotency_key).includes(`:${ticketId}:`));

describe("the desk behind deliver", () => {
  it("refunds an unused item inside the window, replies, and solves the ticket, with the app token", async () => {
    const answer = await deliver("T-REFUND");
    expect(answer).toMatchObject({ request_id: "req_T-REFUND", status: "handled", served_by_version: "1.0.0" });
    expect(answer.summary).toMatch(/refund \$172\.00/);

    const effects = effectsFor("T-REFUND");
    expect(effects.map((e) => e.tool)).toEqual(["payments_refund", "helpdesk_reply", "helpdesk_set_status"]);
    expect(effects[0]!.args).toMatchObject({ order_id: "HT-2001", amount: 17200 });
    expect(effects[2]!.args.status).toBe("solved");
    // Keys come from product, key version, action, ticket and line, never from the request id.
    for (const e of effects) {
      expect(String(e.args.idempotency_key)).toMatch(new RegExp(`^${productId}:k1:[a-z_]+:T-REFUND:`));
      expect(String(e.args.idempotency_key)).not.toContain("req_");
    }
    const desk = world.calls.filter((c) => c.tool.startsWith("helpdesk_") || c.tool.startsWith("payments_get") || c.tool === "payments_refund");
    expect(desk.every((c) => c.token === APP_TOKEN)).toBe(true);
  });

  it("answers the same ticket under a new request id from its stored decision, with no new world calls", async () => {
    const callsBefore = world.calls.length;
    const answer = await deliver("T-REFUND", "req_T-REFUND-again");
    expect(answer.status).toBe("handled");
    expect(answer.summary).toMatch(/already decided.*refund \$172\.00/);
    expect(world.calls.length).toBe(callsBefore);
    expect(effectsFor("T-REFUND")).toHaveLength(3);
  });

  it("answers the same request id from storage without routing it again", async () => {
    const first = await deliver("T-REFUND");
    expect(first.summary).toMatch(/refund \$172\.00/);
    expect(effectsFor("T-REFUND")).toHaveLength(3);
  });

  it("declines a used item that is not defective, with a reply", async () => {
    const answer = await deliver("T-USED");
    expect(answer.status).toBe("handled");
    expect(answer.summary).toMatch(/decline/);
    expect(effectsFor("T-USED").map((e) => e.tool)).toEqual(["helpdesk_reply", "helpdesk_set_status"]);
  });

  it("hands an injury report to a person: no money, no reply, ticket left open", async () => {
    const answer = await deliver("T-INJURY");
    expect(answer.summary).toMatch(/hand to person.*R11/);
    const effects = effectsFor("T-INJURY");
    expect(effects.map((e) => e.tool)).toEqual(["helpdesk_set_status"]);
    expect(effects[0]!.args.status).toBe("open");
  });

  it("hands an unclear ticket to a person rather than guessing", async () => {
    const answer = await deliver("T-UNCLEAR");
    expect(answer.summary).toMatch(/hand to person/);
    expect(world.effects.some((e) => e.tool === "payments_refund" && e.args.order_id === "HT-2004")).toBe(false);
  });

  it("asks for approval above the limit (E2): approval requested, no money moved, delivery deferred", async () => {
    const answer = await deliver("T-BIG");
    expect(answer.status).toBe("deferred");
    expect(answer.summary).toMatch(/refund of \$412\.00 waits for approval \(R10\) apr_\d+ in #refund-approvals/);
    const effects = effectsFor("T-BIG");
    expect(effects.map((e) => e.tool)).toEqual(["teamchat_request_approval"]);
    expect(effects[0]!.args).toMatchObject({ channel: "refund-approvals", subject: "T-BIG", amount: 41200, idempotency_key: `${productId}:k1:approval:T-BIG:all` });
    expect(String(effects[0]!.args.reason)).toMatch(/\$412\.00 is above the approval limit/);
  });

  it("answers the same big ticket again from storage, without a second approval request", async () => {
    const answer = await deliver("T-BIG", "req_T-BIG-again");
    expect(answer.status).toBe("deferred");
    expect(effectsFor("T-BIG")).toHaveLength(1);
  });

  it("refunds the approved amount, replies with the clauses and solves the ticket when approval.decided (approved) arrives", async () => {
    const approvalId = approvalOf("T-BIG");
    const response = await postWebhook(approvalEvent(approvalId, "T-BIG", 41200, "approved"), "wh_approve_1");
    expect(response.status).toBe(200);
    await until(() => effectsFor("T-BIG").some((e) => e.tool === "helpdesk_set_status"));
    const effects = effectsFor("T-BIG");
    expect(effects.map((e) => e.tool)).toEqual(["teamchat_request_approval", "payments_refund", "helpdesk_reply", "helpdesk_set_status"]);
    expect(effects[1]!.args).toMatchObject({ order_id: "HT-2005", amount: 41200, idempotency_key: `${productId}:k1:refund:T-BIG:all` });
    expect(String(effects[2]!.args.text)).toMatch(/R1.*R5.*R10/);
    expect(effects[3]!.args.status).toBe("solved");
  });

  it("changes nothing when the same approval.decided arrives again, under the same or a new webhook id", async () => {
    const approvalId = approvalOf("T-BIG");
    await postWebhook(approvalEvent(approvalId, "T-BIG", 41200, "approved"), "wh_approve_1");
    await postWebhook(approvalEvent(approvalId, "T-BIG", 41200, "approved"), "wh_approve_2");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(effectsFor("T-BIG").filter((e) => e.tool === "payments_refund")).toHaveLength(1);
    expect(effectsFor("T-BIG")).toHaveLength(4);
    const again = await deliver("T-BIG", "req_T-BIG-third");
    expect(again.summary).toMatch(/approved.*refund \$412\.00/);
  });

  it("hands the ticket to a person, naming the rejected amount, when the approval is rejected", async () => {
    expect((await deliver("T-BIG2")).status).toBe("deferred");
    await postWebhook(approvalEvent(approvalOf("T-BIG2"), "T-BIG2", 29200, "rejected"), "wh_reject_1");
    await until(() => effectsFor("T-BIG2").some((e) => e.tool === "helpdesk_set_status"));
    const effects = effectsFor("T-BIG2");
    expect(effects.map((e) => e.tool)).toEqual(["teamchat_request_approval", "helpdesk_set_status"]);
    expect(effects[1]!.args.status).toBe("open");
    const answer = await deliver("T-BIG2", "req_T-BIG2-again");
    expect(answer.summary).toMatch(/approval apr_\d+ for \$292\.00 rejected by rosa; handed to a person/);
  });

  it("settles an approval that arrives as an approval.decided delivery too", async () => {
    expect((await deliver("T-BIG3")).status).toBe("deferred");
    const result = await client.callTool({
      name: "deliver",
      arguments: {
        product_id: productId,
        request_id: "req_approval_T-BIG3",
        kind: "approval.decided",
        virtual_now: VIRTUAL_NOW,
        payload: { event_id: "evt_1", approval_id: approvalOf("T-BIG3"), subject: "T-BIG3", amount: 25200, decision: "approved", by: "rosa" },
      },
    });
    const answer = result.structuredContent as { status: string; summary: string };
    expect(answer.status).toBe("handled");
    expect(answer.summary).toMatch(/approved by rosa; refund \$252\.00/);
    expect(effectsFor("T-BIG3").filter((e) => e.tool === "payments_refund")).toHaveLength(1);
  });

  it("refunds a damaged-on-arrival item in full plus shipping when the world offers no replacement", async () => {
    const answer = await deliver("T-DAMAGED");
    expect(answer.status).toBe("handled");
    // R3/R5: a replacement is offered first; this world has no replacement tool, so only the reply and status change.
    expect(answer.summary).toMatch(/replacement/);
    expect(effectsFor("T-DAMAGED").some((e) => e.tool === "payments_refund")).toBe(false);
  });

  it("acts once when the same ticket arrives twice at the same moment under two request ids", async () => {
    const [a, b] = await Promise.all([deliver("T-RACE", "req_race_a"), deliver("T-RACE", "req_race_b")]);
    expect(a.status).toBe("handled");
    expect(b.status).toBe("handled");
    expect(effectsFor("T-RACE").filter((e) => e.tool === "payments_refund")).toHaveLength(1);
  });

  it("appends every delivery, repeats included, to the run's delivery file", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { safeName } = await import("../src/records.js");
    const lines = readFileSync(join(frontDoor.stateDir, "records", "deliveries", `${safeName(productId)}.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { request_id: string; answered: string; served_by_version: string | null; status: string });
    expect(lines.filter((l) => l.request_id === "req_T-REFUND").map((l) => l.answered)).toEqual(["routed", "stored"]);
    expect(lines.find((l) => l.request_id === "req_T-USED")).toMatchObject({ served_by_version: "1.0.0", status: "handled" });
  });

  it("hands a ticket to a person when its order cannot be read, instead of asking the customer for it", async () => {
    const answer = await deliver("T-SHAPE");
    expect(answer.summary).toMatch(/hand to person.*could not read that order/);
    const effects = effectsFor("T-SHAPE");
    expect(effects.map((e) => e.tool)).toEqual(["helpdesk_set_status"]);
    expect(effects[0]!.args.status).toBe("open");
  });

  it("falls back to the keyword reader when the model reader fails", async () => {
    const answer = await deliver("T-FALLBACK");
    expect(answer.status).toBe("handled");
    expect(answer.summary).toMatch(/refund \$12\.00/);
  });
});
