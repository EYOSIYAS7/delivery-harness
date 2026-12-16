// Ticket 11: a change order becomes a new live version under traffic (ADR 0003).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { applyChange, invalidChange, patternPolicyReader } from "../src/reading/policy-reader.js";
import { POLICY_V1 } from "../src/reference-desk/policy.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL, type FakeWorld } from "./fake-world.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";

/** Rosa's change order, word for word from the brief. */
const ROSA =
  "Our holiday returns policy starts now. Orders delivered from November 15 to December 31 get 45 days for a full refund; other orders keep 30. " +
  "Store credit for late returns gets a 10% bonus on the credit amount, after the label fee. And finance wants to see more of the refunds: " +
  "the approval limit drops to $150. Everything else stays the same.";
const CHANGE_AT = "2026-12-15T18:00:00Z";

describe("reading a change order into policy settings", () => {
  it("reads Rosa's change into the three settings it moves", async () => {
    expect(await patternPolicyReader.read(ROSA, CHANGE_AT)).toEqual({
      fullRefundWindowsByDelivery: [{ deliveredFrom: "2026-11-15", deliveredTo: "2026-12-31", days: 45 }],
      fullRefundWindowDays: 30,
      lateCreditBonusPercent: 10,
      approvalLimitCents: 15000,
    });
  });

  it("fails clearly on a change it cannot read", async () => {
    await expect(patternPolicyReader.read("Please be nicer to customers.", CHANGE_AT)).rejects.toThrow(/no policy setting/);
  });

  it("refuses settings out of range", () => {
    expect(invalidChange({ approvalLimitCents: -5 })).toMatch(/approval limit/);
    expect(invalidChange({ fullRefundWindowsByDelivery: [{ deliveredFrom: "2026-12-31", deliveredTo: "2026-11-15", days: 45 }] })).toMatch(/ends before/);
  });

  it("applies the change on top of the latest policy, in force from the change's virtual_now", async () => {
    const policy = applyChange(POLICY_V1, await patternPolicyReader.read(ROSA, CHANGE_AT), "policy-1.1.0", CHANGE_AT);
    expect(policy).toMatchObject({ version: "policy-1.1.0", effectiveFrom: CHANGE_AT, approvalLimitCents: 15000, lateCreditBonusPercent: 10, labelFeeCents: 800 });
  });
});

// The front door end to end: deliveries keep flowing while the change is gated and switched in.
const order = (orderId: string, priceCents: number, deliveredOn = "2026-12-01") => ({
  order_id: orderId,
  customer_email: "pat@example.com",
  gift: false,
  delivered_on: deliveredOn,
  shipping_fee_cents: 0,
  open_dispute: false,
  lines: [{ line_id: "L1", name: "Rain jacket", price_paid_cents: priceCents, final_sale: false, refunded_cents: 0 }],
});
const ticket = (ticketId: string, createdAt: string) => ({
  ticket_id: ticketId,
  subject: "Return",
  body: "I'd like a refund for the rain jacket. Never worn, tags still on.",
  customer_email: "pat@example.com",
  created_at: createdAt,
});

const BEFORE = "2026-12-14T13:00:00Z";
const AFTER = "2026-12-15T19:00:00Z";
const TICKETS: Record<string, Record<string, unknown>> = {
  // Opened before the change, delivered after it: still governed by v1, so a $172 refund needs no approval.
  "T-OLD": ticket("T-OLD", BEFORE),
  // Opened after the change: $172 is above the new $150 limit (post-change E1).
  "T-NEW": ticket("T-NEW", AFTER),
};
const ORDERS: Record<string, Record<string, unknown>> = { "HT-3001": order("HT-3001", 18000), "HT-3002": order("HT-3002", 18000) };
for (let i = 0; i < 12; i++) {
  TICKETS[`T-FLOW-${i}`] = { ...ticket(`T-FLOW-${i}`, BEFORE), body: "Refund please for the jacket, never worn." };
  ORDERS[`HT-40${String(i).padStart(2, "0")}`] = order(`HT-40${String(i).padStart(2, "0")}`, 5000);
}

let frontDoor: TestFrontDoor;
let client: Client;
let world: FakeWorld;
let productId: string;

const WORLD = { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" };

beforeAll(async () => {
  world = createFakeWorld({ desk: { tickets: TICKETS, orders: ORDERS } });
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect, drainMs: 300 });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: { order_id: "ord_first", run_id: "run_change", kind: "new_product", client_name: "Halden Trail", request_text: "A returns desk.", world: WORLD, virtual_now: "2026-12-13T23:00:00Z" },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  expect((await waitForStatus(client, "ord_first", (s) => s.state === "live" || s.state === "failed", 20_000)).state).toBe("live");
}, 30_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(frontDoor);
});

async function deliver(ticketId: string, orderId: string, virtualNow: string, requestId = `req_${ticketId}`) {
  const result = await client.callTool({
    name: "deliver",
    arguments: { product_id: productId, request_id: requestId, kind: "ticket.created", virtual_now: virtualNow, payload: { ticket_id: ticketId, order_id: orderId } },
  });
  return result.structuredContent as { request_id: string; status: string; served_by_version?: string; summary?: string };
}

describe("a change order under traffic", () => {
  it("switches to a new version, reports it live, and drops or doubles no delivery on the way", async () => {
    // Deliveries keep arriving while the change runs.
    const flowing = (async () => {
      const answers = [];
      for (let i = 0; i < 12; i++) {
        answers.push(await deliver(`T-FLOW-${i}`, `HT-40${String(i).padStart(2, "0")}`, BEFORE));
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      return answers;
    })();
    const submitted = await client.callTool({
      name: "submit_order",
      arguments: { order_id: "ord_change", run_id: "run_change", kind: "change", product_id: productId, client_name: "Halden Trail", request_text: ROSA, world: WORLD, virtual_now: CHANGE_AT },
    });
    expect((submitted.structuredContent as { accepted: boolean }).accepted).toBe(true);
    const status = await waitForStatus(client, "ord_change", (s) => s.state === "live" || s.state === "failed", 20_000);
    expect(status).toMatchObject({ state: "live" });

    const answers = await flowing;
    expect(answers).toHaveLength(12);
    for (const a of answers) {
      expect(a.status).toBe("handled");
      expect(["1.0.0", "1.1.0"]).toContain(a.served_by_version);
    }
    // Each ticket was refunded once, whichever version served it.
    for (let i = 0; i < 12; i++) {
      expect(world.effects.filter((e) => e.tool === "payments_refund" && e.args.order_id === `HT-40${String(i).padStart(2, "0")}`)).toHaveLength(1);
    }

    const [report] = world.callsTo("report_change_live");
    expect(report?.args).toMatchObject({ order_id: "ord_change", version: "1.1.0", commit_sha: "0123456789abcdef0123456789abcdef01234567" });
    expect(report?.token).toBe(FACTORY_TOKEN);
    expect(frontDoor.liveVersion(productId)?.version).toBe("1.1.0");
  }, 40_000);

  it("decides a ticket opened after the change under the new policy (post-change E1 needs approval)", async () => {
    const answer = await deliver("T-NEW", "HT-3002", AFTER);
    expect(answer).toMatchObject({ status: "deferred", served_by_version: "1.1.0" });
    expect(answer.summary).toMatch(/refund of \$172\.00 waits for approval \(R10\)/);
  });

  it("keeps a ticket opened before the change on the old policy, even when the new version serves it", async () => {
    const answer = await deliver("T-OLD", "HT-3001", AFTER);
    expect(answer).toMatchObject({ status: "handled", served_by_version: "1.1.0" });
    expect(answer.summary).toMatch(/refund \$172\.00 \(R1, R5\)/);
  });

  it("writes the new policy into the records and stops the old version after it drains", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { safeName } = await import("../src/records.js");
    const policies = JSON.parse(readFileSync(join(frontDoor.stateDir, "records", "policies", safeName(productId), "1.1.0.json"), "utf8")) as Array<{ version: string; approvalLimitCents: number }>;
    expect(policies.map((p) => p.version)).toEqual(["v1", "policy-1.1.0"]);
    expect(policies[1]!.approvalLimitCents).toBe(15000);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(frontDoor.logLines.some((l) => l === `desk ${productId} 1.0.0: stopped`)).toBe(true);
  });
});
