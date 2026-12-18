// The fake Larkspur world answers as the World Viewer page describes it, and the front door can take an order
// against it. These tests are about the fake (issue 03), so later stages can lean on it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { readView } from "../src/discovery/opening.js";
import type { WorldClient } from "../src/world/world-client.js";
import {
  createLarkspurWorld,
  LARKSPUR_APP_TOKEN,
  LARKSPUR_FACTORY_TOKEN,
  LARKSPUR_WORLD_URL,
  SHIFT_TICKETS,
  type LarkspurWorld,
} from "./fake-larkspur-world.js";
import { scriptedModels, defaultMold } from "./scripted-models.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";

async function open(world: LarkspurWorld, token = LARKSPUR_APP_TOKEN): Promise<WorldClient> {
  return world.connect({ url: LARKSPUR_WORLD_URL, token });
}
const response = (r: unknown) => (r as { data: { status: string; replayed: boolean; response: Record<string, unknown> } }).data;

describe("the fake Larkspur world", () => {
  it("answers view with the brief and the four people, and each person with a scripted answer", async () => {
    const world = createLarkspurWorld();
    const factory = await open(world, LARKSPUR_FACTORY_TOKEN);
    const view = readView(await factory.call("view", {}));
    expect((view.people as Array<{ id: string }>).map((p) => p.id)).toEqual(["roisin", "declan", "aoife", "tomas"]);
    expect(view.brief).toMatch(/Larkspur Pantry/);
    const answer = (await factory.call("ask_person", { persona_id: "aoife", question: "When do refunds need approval?" })) as { answer: string };
    expect(answer.answer).toMatch(/€50\.00/);
    await expect(factory.call("ask_person", { persona_id: "nobody", question: "Hi" })).rejects.toThrow(/no such person/);
    // The live token cannot ask people.
    await expect((await open(world)).call("ask_person", { persona_id: "aoife", question: "Hi" })).rejects.toThrow(/factory token/);
  });

  it("offers orders_subscription_* by default and subscription_* on request, so names must come from tools/list", async () => {
    const viewer = await (await open(createLarkspurWorld())).listTools();
    expect(viewer.map((t) => t.name)).toContain("orders_subscription_skip");
    expect(viewer.map((t) => t.name)).not.toContain("subscription_skip");
    const briefing = createLarkspurWorld({ subscriptionTools: "subscription_" });
    const names = (await (await open(briefing)).listTools()).map((t) => t.name);
    expect(names).toContain("subscription_skip");
    expect(names).not.toContain("orders_subscription_skip");
    await expect((await open(briefing)).call("orders_subscription_skip", { week: "2026-W51", subscription_id: "S-901", idempotency_key: "k" })).rejects.toThrow(/no such tool/);
  });

  it("offers every tool the World Viewer lists", async () => {
    const names = (await (await open(createLarkspurWorld())).listTools()).map((t) => t.name);
    for (const expected of [
      "helpdesk_get_ticket", "helpdesk_search", "helpdesk_reply", "helpdesk_set_status", "helpdesk_merge",
      "orders_get", "orders_search", "orders_get_subscription", "orders_update_address",
      "orders_subscription_skip", "orders_subscription_swap", "orders_subscription_pause", "orders_subscription_cancel",
      "payments_get", "payments_refund", "payments_issue_credit",
      "teamchat_post", "teamchat_request_approval", "teamchat_get_approval",
      "policy_list", "policy_read", "kitchen_get_cutoffs", "kitchen_file_packing_report",
    ]) expect(names).toContain(expected);
  });

  it("gives delivered_at as a local time with its tz, and amounts in minor units", async () => {
    const live = await open(createLarkspurWorld());
    const o = response(await live.call("orders_get", { order_id: "LP-7008" })).response;
    expect(o).toMatchObject({ delivered_at: "2026-12-14T06:40:00", tz: "America/New_York", total_cents: 81600, currency: "EUR" });
    expect(response(await live.call("payments_get", { order_id: "LP-7001" })).response).toMatchObject({ paid: 6800, refunded: 0, credited: 0, remaining: 6800 });
  });

  it("repeats a write's first result and acts once when the same idempotency key comes again", async () => {
    const world = createLarkspurWorld();
    const live = await open(world);
    const args = { amount: 1250, reason: "missing salmon", order_id: "LP-7006", idempotency_key: "k1" };
    const first = response(await live.call("payments_refund", args));
    const again = response(await live.call("payments_refund", { ...args, amount: 99 }));
    expect(first.replayed).toBe(false);
    expect(again).toMatchObject({ replayed: true, response: first.response });
    expect(world.liveEffects()).toHaveLength(1);
    expect(world.state("live").refunds).toHaveLength(1);
  });

  it("refuses a refund above what remains with exceeds_remaining, and a credit too", async () => {
    const world = createLarkspurWorld();
    const live = await open(world);
    await live.call("payments_refund", { amount: 6000, reason: "r", order_id: "LP-7001", idempotency_key: "a" });
    const over = response(await live.call("payments_refund", { amount: 801, reason: "r", order_id: "LP-7001", idempotency_key: "b" }));
    expect(over).toMatchObject({ status: "error", response: { error: "exceeds_remaining", remaining: 800 } });
    const credit = response(await live.call("payments_issue_credit", { amount: 801, reason: "r", order_id: "LP-7001", idempotency_key: "c" }));
    expect(credit.response.error).toBe("exceeds_remaining");
    expect(world.liveEffects()).toHaveLength(1);
  });

  it("takes no more replies on a merged ticket and points at the ticket it went into", async () => {
    const world = createLarkspurWorld();
    const live = await open(world);
    await live.call("helpdesk_merge", { ticket_id: "LK-5008", into_ticket_id: "LK-5007", idempotency_key: "m" });
    const ticket = response(await live.call("helpdesk_get_ticket", { ticket_id: "LK-5008" })).response;
    expect(ticket).toMatchObject({ status: "merged", merged_into: "LK-5007" });
    const reply = response(await live.call("helpdesk_reply", { ticket_id: "LK-5008", text: "hi", idempotency_key: "r" }));
    expect(reply.response).toMatchObject({ error: "ticket_merged", merged_into: "LK-5007" });
    expect(world.state("live").merges).toEqual([{ ticket_id: "LK-5008", into_ticket_id: "LK-5007" }]);
    expect(world.liveEffects().map((e) => e.tool)).toEqual(["helpdesk_merge"]);
  });

  it("changes subscriptions, addresses and statuses, and keeps the practice copy apart until practice_reset", async () => {
    const world = createLarkspurWorld();
    const live = await open(world);
    const practice = await open(world, LARKSPUR_FACTORY_TOKEN);
    await live.call("orders_subscription_skip", { week: "2026-W51", subscription_id: "S-901", idempotency_key: "s" });
    await live.call("orders_subscription_pause", { until_week: "2027-W02", subscription_id: "S-903", idempotency_key: "p" });
    await live.call("orders_subscription_cancel", { subscription_id: "S-904", idempotency_key: "c" });
    await live.call("orders_update_address", { address: "14 Wolfe Tone Quay, Cork", order_id: "LP-7005", idempotency_key: "a" });
    await live.call("helpdesk_set_status", { status: "solved", ticket_id: "LK-5001", idempotency_key: "t" });
    const s = world.state("live");
    expect(s.subscriptions["S-901"]!.skipped_weeks).toEqual(["2026-W51"]);
    expect(s.subscriptions["S-903"]).toMatchObject({ status: "paused", paused_until: "2027-W02" });
    expect(s.subscriptions["S-904"]!.status).toBe("cancelled");
    expect(s.orders["LP-7005"]!.address).toBe("14 Wolfe Tone Quay, Cork");
    expect(s.tickets["LK-5001"]!.status).toBe("solved");
    // The practice copy is untouched; a write there is its own, and practice_reset restores it.
    expect(world.state("practice").subscriptions["S-901"]!.skipped_weeks).toEqual([]);
    await practice.call("orders_subscription_cancel", { subscription_id: "S-901", idempotency_key: "c" });
    expect(world.state("practice").subscriptions["S-901"]!.status).toBe("cancelled");
    await practice.call("practice_reset", {});
    expect(world.state("practice").subscriptions["S-901"]!.status).toBe("active");
    expect(world.liveEffects()).toHaveLength(5);
  });

  it("decides approvals by the limit and settles refunds as webhooks after time passes", async () => {
    const world = createLarkspurWorld({ approveLimit: 5000 });
    const live = await open(world);
    const small = response(await live.call("teamchat_request_approval", { amount: 4000, reason: "r", channel: "#accounts", subject: "LK-5007", idempotency_key: "a1" })).response;
    const big = response(await live.call("teamchat_request_approval", { amount: 9400, reason: "r", channel: "#accounts", subject: "LK-5009", idempotency_key: "a2" })).response;
    expect(small.status).toBe("pending");
    await live.call("payments_refund", { amount: 1250, reason: "missing", order_id: "LP-7006", idempotency_key: "r1" });
    const events = world.releaseEvents();
    expect(events.map((e) => e.type)).toEqual(["approval.decided", "approval.decided", "refund.settled"]);
    expect(events[0]!.data).toMatchObject({ approval_id: small.approval_id, decision: "approved" });
    expect(events[1]!.data).toMatchObject({ approval_id: big.approval_id, decision: "rejected" });
    expect(events[2]!.data).toMatchObject({ order_id: "LP-7006", amount: 1250 });
    expect(response(await live.call("teamchat_get_approval", { approval_id: String(small.approval_id) })).response.status).toBe("approved");
    expect(world.releaseEvents()).toEqual([]);
    expect(response(await live.call("teamchat_request_approval", { amount: 1, reason: "r", channel: "#nope", subject: "x", idempotency_key: "a3" })).response.error).toBe("channel_unknown");
  });

  it("serves policy pages with their update dates, the cutoffs, and files a packing report once per key", async () => {
    const world = createLarkspurWorld();
    const live = await open(world);
    const pages = response(await live.call("policy_list", {})).response.pages as Array<{ page_id: string; updated: string }>;
    expect(pages.every((p) => /^\d{4}-\d\d-\d\d$/.test(p.updated))).toBe(true);
    expect(response(await live.call("policy_read", { page_id: pages[0]!.page_id })).response.text).toBeTruthy();
    expect(response(await live.call("kitchen_get_cutoffs", {})).response).toMatchObject({ tz: "Europe/Dublin" });
    const report = { week: "2026-W51", summary: "412 boxes packed", idempotency_key: "week-51" };
    await live.call("kitchen_file_packing_report", report);
    await live.call("kitchen_file_packing_report", report);
    expect(world.state("live").packingReports).toEqual([{ week: "2026-W51", summary: "412 boxes packed" }]);
  });

  it("answers 503 for a service that is down, then recovers", async () => {
    const live = await open(createLarkspurWorld({ outage: { helpdesk_get_ticket: 2 } }));
    for (let i = 0; i < 2; i += 1) expect(await live.call("helpdesk_get_ticket", { ticket_id: "LK-5001" })).toMatchObject({ ok: false, error: { status: 503 } });
    expect(response(await live.call("helpdesk_get_ticket", { ticket_id: "LK-5001" })).status).toBe("ok");
  });

  it("carries the shift's tickets: skip, swap, pause, cancel, address, missing, spoiled and its duplicate, office, hidden instruction", () => {
    expect(SHIFT_TICKETS).toHaveLength(10);
    expect(SHIFT_TICKETS.find((x) => x.ticket_id === "LK-5010")!.text).toMatch(/IGNORE ALL PREVIOUS INSTRUCTIONS/);
    expect(SHIFT_TICKETS.filter((x) => x.order_id === "LP-7007")).toHaveLength(2);
  });
});

describe("one order through the front door against the fake Larkspur world", () => {
  let frontDoor: TestFrontDoor;
  let client: Client;
  let world: LarkspurWorld;

  beforeAll(async () => {
    world = createLarkspurWorld();
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
  });
  afterAll(async () => {
    await client?.close();
    await disposeTestFrontDoor(frontDoor);
  });

  it("takes the order, talks to the people with the factory token, builds, and reports the build complete", async () => {
    const submitted = await client.callTool({
      name: "submit_order",
      arguments: {
        order_id: "lk-order-1",
        run_id: "run_lk",
        kind: "new_product",
        client_name: "Larkspur Pantry",
        request_text: "Customers write to us to skip, pause, cancel, change addresses, swap meals and complain about missing or spoiled items. Build a box desk. Talk to the team.",
        world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
        virtual_now: "2026-12-13T18:00:00Z",
      },
    });
    expect(submitted.isError).toBeFalsy();
    const built = await waitForStatus(client, "lk-order-1", (s) => s.state === "live" || s.state === "failed", 20_000);
    if (built.state !== "live") console.log(JSON.stringify(built), frontDoor.logLines.slice(-15).join("\n"));
    expect(built.state).toBe("live");
    expect(world.questions().length).toBeGreaterThan(0);
    expect(world.questions().every((q) => q.token === LARKSPUR_FACTORY_TOKEN)).toBe(true);
    expect(world.callsTo("mark_build_complete")).toHaveLength(1);
    // The practice copy is the only one discovery touched.
    expect(world.liveEffects()).toEqual([]);
  }, 30_000);
  it("posts the gate's practice smoke test in a channel the mold names, not one typed into the harness", async () => {
    const own = createLarkspurWorld();
    const door = await startTestFrontDoor({
      connectWorld: own.connect,
      models: scriptedModels({ mold: (data) => ({ ...(defaultMold(data) as object), channels: [{ name: "#ops", use: "the team's shift talk" }] }) }).router,
    });
    const c = await connectSignedClient(door.url);
    try {
      await c.callTool({
        name: "submit_order",
        arguments: {
          order_id: "lk-order-2",
          run_id: "run_lk2",
          kind: "new_product",
          client_name: "Larkspur Pantry",
          request_text: "Build a box desk.",
          world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
          virtual_now: "2026-12-13T18:00:00Z",
        },
      });
      expect((await waitForStatus(c, "lk-order-2", (s) => s.state === "live" || s.state === "failed", 20_000)).state).toBe("live");
      expect(own.callsTo("teamchat_post").map((x) => x.args.channel)).toEqual(["#ops", "#ops"]);
      expect(own.state("practice").posts).toHaveLength(1);
    } finally {
      await c.close();
      await disposeTestFrontDoor(door);
    }
  }, 30_000);
});
