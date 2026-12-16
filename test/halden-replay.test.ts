// Seam A replay of the graded Halden Trail run (2026-12-16): the 40 real tickets, orders and returns
// histories, offered under the live world's real tool names (test/fixtures/halden-trail-run1.json), with
// Rosa's change order switched in at the virtual time it came. In that run every ticket went to a person
// because the order's lines came keyed by line id; here none may.
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keywordReader, modelReader, readerChain } from "../src/reading/ticket-reader.js";
import type { WorldTool } from "../src/world/world-client.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL, type FakeWorld } from "./fake-world.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";

interface RealTicket {
  text: string;
  ticket: { id: string; order_id: string; created_at: string; customer: string };
}
const run = JSON.parse(readFileSync(new URL("./fixtures/halden-trail-run1.json", import.meta.url), "utf8")) as {
  tools: WorldTool[];
  tickets: Record<string, RealTicket>;
  orders: Record<string, Record<string, unknown>>;
  returns: Record<string, { returns: Array<Record<string, unknown>> }>;
};

const ROSA =
  "Our holiday returns policy starts now. Orders delivered from November 15 to December 31 get 45 days for a full refund; other orders keep 30. " +
  "Store credit for late returns gets a 10% bonus on the credit amount, after the label fee. And finance wants to see more of the refunds: " +
  "the approval limit drops to $150. Everything else stays the same.";
/** In the graded run the change came in at 15:00 US Eastern on Monday (policy-1.1.0 in force from then). */
const CHANGE_AT = "2026-12-14T20:00:00Z";
const WORLD = { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" };

const utc = (t: string) => new Date(t).toISOString();
const byOpening = Object.values(run.tickets).sort((a, b) => Date.parse(a.ticket.created_at) - Date.parse(b.ticket.created_at));

let frontDoor: TestFrontDoor;
let client: Client;
let world: FakeWorld;
let productId: string;
const answers = new Map<string, { status: string; summary: string; served_by_version?: string }>();

beforeAll(async () => {
  world = createFakeWorld({
    halden: {
      // The fake world's base serves the shared tools (team chat posts, policy pages) to both tokens.
      tools: run.tools.filter((t) => !["teamchat_post", "policy_list", "policy_read"].includes(t.name)),
      tickets: structuredClone(run.tickets) as unknown as Record<string, Record<string, unknown>>,
      orders: structuredClone(run.orders),
      returns: Object.fromEntries(Object.entries(run.returns).map(([c, r]) => [c, r.returns])),
    },
  });
  // HALDEN_REPLAY_MODEL=1 (with NVIDIA_API_KEY) reads tickets as the live harness does: Nemotron, then keywords.
  const ticketReader =
    process.env.HALDEN_REPLAY_MODEL === "1" && process.env.NVIDIA_API_KEY
      ? readerChain([modelReader({ apiKey: process.env.NVIDIA_API_KEY }), keywordReader], () => {})
      : keywordReader;
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect, drainMs: 200, ticketReader });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: { order_id: "halden-order-1", run_id: "run_replay", kind: "new_product", client_name: "Halden Trail", request_text: "A returns desk.", world: WORLD, virtual_now: "2026-12-13T23:00:00Z" },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  const built = await waitForStatus(client, "halden-order-1", (s) => s.state === "live" || s.state === "failed", 20_000);
  if (built.state !== "live") console.log(JSON.stringify(built), frontDoor.logLines.slice(-15).join("\n"));
  expect(built.state).toBe("live");

  let changed = false;
  for (const t of byOpening) {
    const virtualNow = utc(t.ticket.created_at);
    if (!changed && virtualNow >= CHANGE_AT) {
      await client.callTool({
        name: "submit_order",
        arguments: { order_id: "halden-change-1", run_id: "run_replay", kind: "change", product_id: productId, client_name: "Halden Trail", request_text: ROSA, world: WORLD, virtual_now: CHANGE_AT },
      });
      expect((await waitForStatus(client, "halden-change-1", (s) => s.state === "live" || s.state === "failed", 20_000)).state).toBe("live");
      changed = true;
    }
    const result = await client.callTool({
      name: "deliver",
      arguments: { product_id: productId, request_id: t.ticket.id, kind: "ticket.created", virtual_now: virtualNow, payload: { ticket_id: t.ticket.id, order_id: t.ticket.order_id } },
    });
    answers.set(t.ticket.id, result.structuredContent as { status: string; summary: string; served_by_version?: string });
  }
  // The table a person reads to check the outcomes against the policy.
  const table = byOpening.map((t) => `${t.ticket.id} [${answers.get(t.ticket.id)?.served_by_version}] ${answers.get(t.ticket.id)?.summary}`).join("\n");
  if (process.env.HALDEN_REPLAY_OUT) writeFileSync(process.env.HALDEN_REPLAY_OUT, `${table}\n`);
}, 120_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(frontDoor);
});

const effects = (ticketId: string) => world.effects.filter((e) => e.args.ticket_id === ticketId || String(e.args.idempotency_key).includes(`:${ticketId}:`));

describe("replaying the graded Halden Trail run", () => {
  it("reads every order: no ticket goes to a person for an unreadable order", () => {
    expect([...answers.values()].filter((a) => /could not read that order/.test(a.summary))).toEqual([]);
    // Handled, or deferred while an approval is pending (R10).
    expect([...answers.entries()].filter(([, a]) => a.status !== "handled" && !/waits for approval/.test(a.summary))).toEqual([]);
  });

  it("TK-101 (E1): refunds $172 on line L1 with the real payments_refund, charges the label, replies, solves", () => {
    expect(answers.get("TK-101")?.summary).toMatch(/refund \$172\.00 \(R1, R5\)/);
    const e = effects("TK-101");
    expect(e.map((x) => x.tool)).toEqual(["payments_refund", "payments_label", "helpdesk_reply", "helpdesk_set_status"]);
    expect(e[0]!.args).toMatchObject({ order_id: "HO-101", line_id: "L1", amount: 17200 });
    expect(e[1]!.args).toMatchObject({ line_id: "L1", free: false });
    expect(e[3]!.args.status).toBe("solved");
  });

  it("TK-120 (after the change): the same $172 refund is above the new $150 limit, so it asks for approval", () => {
    expect(answers.get("TK-120")?.served_by_version).toBe("1.1.0");
    expect(effects("TK-120").map((x) => x.tool)).toContain("teamchat_request_approval");
    expect(effects("TK-120").some((x) => x.tool === "payments_refund")).toBe(false);
  });
});
