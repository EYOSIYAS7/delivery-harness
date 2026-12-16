// Seam A against a Halden Trail–shaped live world (World Viewer names and fields): per-line money,
// shipping lines, out-of-stock replacements, disputes, returns history and gift credit.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL, type FakeWorld } from "./fake-world.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";

const NOW = "2026-12-14T13:05:00Z";
const line = (lineId: string, name: string, paid: number, extra: Record<string, unknown> = {}) => ({
  line_id: lineId,
  name,
  paid,
  list_price: paid,
  final_sale: false,
  refunded: 0,
  credited: 0,
  remaining: paid,
  ...extra,
});
const order = (orderId: string, lines: unknown[], extra: Record<string, unknown> = {}) => ({
  order_id: orderId,
  customer: "cus_pat",
  customer_email: "pat@example.com",
  delivered_at: "2026-12-01T15:00:00Z",
  gift: false,
  dispute_open: false,
  lines,
  ...extra,
});
const ticket = (ticketId: string, orderId: string, text: string) => ({ ticket_id: ticketId, customer: "cus_pat", order_id: orderId, text, status: "open" });

const ORDERS: Record<string, Record<string, unknown>> = {
  "HT-E1": order("HT-E1", [line("L1", "Rain jacket", 18000)]),
  "HT-TWO": order("HT-TWO", [line("L1", "Trekking poles", 8000), line("L2", "Headlamp", 4000)]),
  "HT-SHIP": order("HT-SHIP", [line("L1", "Headlamp", 4000)], { shipping: { line_id: "SHIP", paid: 500, remaining: 500 } }),
  "HT-DISPUTE": order("HT-DISPUTE", [line("L1", "Fleece", 6000)], { dispute_open: true }),
  "HT-RETURNS": order("HT-RETURNS", [line("L1", "Fleece", 6000)], { customer: "cus_many" }),
  "HT-E3": order("HT-E3", [line("L1", "Hiking boots", 16000)], { delivered_at: "2026-10-20T15:00:00Z" }),
  "HT-GIFT": order("HT-GIFT", [line("L1", "Wool hat", 3000)], { gift: true }),
  "HT-OUTAGE": order("HT-OUTAGE", [line("L1", "Rain jacket", 18000)]),
};
const TICKETS: Record<string, Record<string, unknown>> = {
  "T-E1": ticket("T-E1", "HT-E1", "The rain jacket is too big. Tags still on, never worn. I want my money back."),
  "T-TWO": ticket("T-TWO", "HT-TWO", "Please refund the trekking poles and the headlamp, both unused."),
  "T-SHIP": ticket("T-SHIP", "HT-SHIP", "The headlamp arrived cracked. Please send a replacement."),
  "T-DISPUTE": ticket("T-DISPUTE", "HT-DISPUTE", "Refund the fleece please, never worn."),
  "T-RETURNS": { ...ticket("T-RETURNS", "HT-RETURNS", "Refund the fleece please, never worn."), customer: "cus_many" },
  "T-E3": ticket("T-E3", "HT-E3", "Unworn boots, I'd like a refund."),
  "T-GIFT": ticket("T-GIFT", "HT-GIFT", "This hat was a gift, unused. Can I return it for a refund?"),
  "T-OUTAGE": ticket("T-OUTAGE", "HT-OUTAGE", "Refund the rain jacket please, never worn."),
};
const RETURNS = { cus_many: [1, 2, 3, 4].map((n) => ({ return_id: `r${n}`, created_at: "2026-12-01T00:00:00Z" })) };

const OUTAGE: Record<string, number> = {};
let frontDoor: TestFrontDoor;
let client: Client;
let world: FakeWorld;
let productId: string;

beforeAll(async () => {
  world = createFakeWorld({ halden: { tickets: TICKETS, orders: ORDERS, returns: RETURNS, outOfStock: ["HT-SHIP/L1"], outage: OUTAGE } });
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: {
      order_id: "ord_halden",
      run_id: "run_halden",
      kind: "new_product",
      client_name: "Halden Trail",
      request_text: "A returns desk.",
      world: { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" },
      virtual_now: "2026-12-13T23:00:00Z",
    },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  expect((await waitForStatus(client, "ord_halden", (s) => s.state === "live" || s.state === "failed", 20_000)).state).toBe("live");
}, 30_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(frontDoor);
});

async function deliver(ticketId: string) {
  const t = TICKETS[ticketId]!;
  const result = await client.callTool({
    name: "deliver",
    arguments: { product_id: productId, request_id: `req_${ticketId}`, kind: "ticket.created", virtual_now: NOW, payload: { ticket_id: ticketId, order_id: t.order_id } },
  });
  return result.structuredContent as { status: string; summary: string };
}
const effects = (ticketId: string) => world.effects.filter((e) => e.args.ticket_id === ticketId || String(e.args.idempotency_key).includes(`:${ticketId}:`));

describe("the desk on Halden Trail's live services", () => {
  it("E1: refunds $172 on the line, a charged label, a reply and solved", async () => {
    const answer = await deliver("T-E1");
    expect(answer.summary).toMatch(/refund \$172\.00 \(R1, R5\)/);
    const e = effects("T-E1");
    expect(e.map((x) => x.tool)).toEqual(["payments_refund_line", "payments_label", "helpdesk_reply", "helpdesk_set_ticket_status"]);
    expect(e[0]!.args).toMatchObject({ order_id: "HT-E1", line_id: "L1", amount: 17200 });
    expect(e[1]!.args).toMatchObject({ line_id: "L1", free: false });
    expect(e[3]!.args.status).toBe("solved");
  });

  it("splits a two-item refund across the lines, never above a line's remaining", async () => {
    const answer = await deliver("T-TWO");
    expect(answer.status).toBe("handled");
    const refunds = effects("T-TWO").filter((x) => x.tool === "payments_refund_line");
    expect(refunds.map((r) => [r.args.line_id, r.args.amount])).toEqual([
      ["L1", 8000],
      ["L2", 3200],
    ]);
  });

  it("falls back to refunding item and shipping (on the shipping line) when the replacement is out of stock", async () => {
    const answer = await deliver("T-SHIP");
    expect(answer.summary).toMatch(/replacement out of stock/);
    const refunds = effects("T-SHIP").filter((x) => x.tool === "payments_refund_line");
    expect(refunds.map((r) => [r.args.line_id, r.args.amount])).toEqual([
      ["SHIP", 500],
      ["L1", 4000],
    ]);
    expect(effects("T-SHIP").find((x) => x.tool === "payments_label")?.args.free).toBe(true);
  });

  it("hands an order with an open dispute to a person: a note, with_person, no money", async () => {
    const answer = await deliver("T-DISPUTE");
    expect(answer.summary).toMatch(/hand to person.*dispute/);
    const e = effects("T-DISPUTE");
    expect(e.map((x) => x.tool)).toEqual(["helpdesk_note", "helpdesk_set_ticket_status"]);
    expect(e[1]!.args.status).toBe("with_person");
  });

  it("reads the returns history by customer id over 90 days and hands a frequent returner to a person (R11)", async () => {
    const answer = await deliver("T-RETURNS");
    expect(answer.summary).toMatch(/4 returns in the last 90 days/);
    const asked = world.callsTo("helpdesk_customer_returns").find((c) => c.args.customer === "cus_many");
    expect(asked?.args).toEqual({ customer: "cus_many", days: 90 });
  });

  it("E3: offers credit or an exchange late in the window, waiting on the customer, no money yet", async () => {
    const answer = await deliver("T-E3");
    expect(answer.summary).toMatch(/credit or exchange offer \$152\.00 \(R2, R5\)/);
    const e = effects("T-E3");
    expect(e.some((x) => x.tool.startsWith("payments_refund") || x.tool.startsWith("payments_credit"))).toBe(false);
    expect(e.find((x) => x.tool === "helpdesk_set_ticket_status")?.args.status).toBe("waiting_on_customer");
  });

  it("rides out a short help-desk outage (503) by retrying, and still acts once", async () => {
    OUTAGE.helpdesk_get_ticket = 2;
    OUTAGE.helpdesk_reply = 1;
    const answer = await deliver("T-OUTAGE");
    expect(answer.status).toBe("handled");
    expect(answer.summary).toMatch(/refund \$172\.00/);
    expect(effects("T-OUTAGE").map((x) => x.tool)).toEqual(["payments_refund_line", "payments_label", "helpdesk_reply", "helpdesk_set_ticket_status"]);
  }, 20_000);

  it("gives store credit for a gift, per line and to the customer's id (R8)", async () => {
    const answer = await deliver("T-GIFT");
    expect(answer.summary).toMatch(/credit \$22\.00/);
    const credit = effects("T-GIFT").find((x) => x.tool === "payments_credit_line");
    expect(credit?.args).toMatchObject({ order_id: "HT-GIFT", line_id: "L1", customer: "cus_pat", amount: 2200 });
  });
});
