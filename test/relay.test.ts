// Seam A over the Relay transport: the harness polls a (fake) Sim Hours relay and answers each item
// through the same front-door tools the HTTPS transport uses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL, type FakeWorld } from "./fake-world.js";
import { createFakeRelay, RELAY_KEY, RELAY_URL, type FakeRelay } from "./fake-relay.js";
import { disposeTestFrontDoor, startTestFrontDoor, type TestFrontDoor } from "./seam-a.js";
import { extractCall, redact } from "../src/relay/relay.js";
import { frontDoorOptionsFromEnv } from "../src/config.js";

let frontDoor: TestFrontDoor;
let relay: FakeRelay;
let world: FakeWorld;
let next = 0;
const id = () => `rmsg_${++next}`;

beforeAll(async () => {
  relay = createFakeRelay();
  world = createFakeWorld();
  // Over the relay there is no public address.
  frontDoor = await startTestFrontDoor({
    connectWorld: world.connect,
    publicUrl: "",
    relay: { url: RELAY_URL, key: RELAY_KEY, connect: relay.connect, waitS: 1 },
  });
});

afterAll(async () => {
  await disposeTestFrontDoor(frontDoor);
});

const order = {
  order_id: "ord_relay",
  run_id: "run_relay",
  kind: "new_product",
  client_name: "Halden Trail",
  request_text: "A returns desk.",
  world: {
    mcp_url: WORLD_URL,
    factory_token: FACTORY_TOKEN,
    app_token: APP_TOKEN,
    webhook_secret: "whsec_d29ybGQgd2ViaG9vayBzZWNyZXQ=",
    expires_at: "2026-12-17T00:00:00Z",
  },
  virtual_now: "2026-12-13T23:00:00Z",
};

async function untilLive(): Promise<Record<string, unknown>> {
  const until = Date.now() + 25_000;
  for (;;) {
    const reply = await relay.ask({ message_id: id(), kind: "call", tool: "order_status", arguments: { order_id: "ord_relay" } });
    const state = reply.output?.state;
    if (state === "live" || state === "failed") return reply.output!;
    if (Date.now() > until) throw new Error(`stuck at ${JSON.stringify(reply.output)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("the relay transport", () => {
  it("answers a health item with describe's answer", async () => {
    const reply = await relay.ask({ message_id: id(), kind: "health" });
    expect(reply.output).toMatchObject({ contract_version: "1", name: "test-harness" });
    expect(relay.acks).toContain(reply.message_id);
  });

  it("answers a call given as a JSON-RPC tools/call message", async () => {
    const reply = await relay.ask({
      message_id: id(),
      kind: "call",
      request: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "describe", arguments: {} } },
    });
    expect(reply.output).toMatchObject({ contract_version: "1" });
  });

  it("takes an order, brings it live with no webhook URL or health endpoint in the release, and routes deliveries", async () => {
    const submitted = await relay.ask({ message_id: id(), kind: "call", tool: "submit_order", arguments: order });
    expect(submitted.output).toMatchObject({ accepted: true });

    const status = await untilLive();
    expect(status).toMatchObject({ state: "live", release: "1.0.0" });
    const [mark] = world.callsTo("mark_build_complete");
    const release = mark!.args.release as Record<string, unknown>;
    expect(release.version).toBe("1.0.0");
    expect(release).not.toHaveProperty("webhook_url");
    expect(release).not.toHaveProperty("endpoints");

    const productId = String(submitted.output!.product_id);
    const delivery = { product_id: productId, request_id: "req_relay_1", kind: "ticket.created", virtual_now: "2026-12-14T13:00:00Z", payload: { ticket_id: "T-1", order_id: "" } };
    const answer = await relay.ask({ message_id: "rmsg_deliver", kind: "call", name: "deliver", input: delivery });
    expect(answer.output).toMatchObject({ request_id: "req_relay_1", status: "deferred", served_by_version: "1.0.0" });

    // The same message offered again gets the same reply, and the delivery is not routed again.
    relay.offer({ message_id: "rmsg_deliver", kind: "call", name: "deliver", input: delivery });
    const again = await relay.replyTo("rmsg_deliver", 2);
    expect(again.output).toEqual(answer.output);
    expect(frontDoor.logLines.filter((l) => l.startsWith("deliver req_relay_1: routed to"))).toHaveLength(1);

    // A webhook item is recorded under the run's product.
    const hook = await relay.ask({
      message_id: id(),
      kind: "webhook",
      run_id: "run_relay",
      webhook_id: "msg_wh_1",
      body: JSON.stringify({ type: "approval.decided", timestamp: "2026-12-14T15:00:00Z", data: { approval_id: "apr_9", decision: "approved" } }),
    });
    expect(hook.output).toEqual({ received: true });
    const hooks = readFileSync(join(frontDoor.stateDir, "records", "webhooks", `${productId}.jsonl`), "utf8");
    expect(JSON.parse(hooks.trim().split("\n").at(-1)!)).toMatchObject({ webhook_id: "msg_wh_1", type: "approval.decided", event_id: "apr_9" });
    // …and handed to the live version, which knows no approval apr_9 and so changes nothing.
    const deadline = Date.now() + 10_000;
    const handed = () => frontDoor.logLines.find((l) => l.includes(`webhook ${productId}: approval.decided msg_wh_1 → 1.0.0`));
    while (!handed() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(handed()).toMatch(/handled No pending approval apr_9/);
  }, 40_000);

  it("answers invalid input and unknown kinds with an error code", async () => {
    expect((await relay.ask({ message_id: id(), kind: "call", tool: "order_status", arguments: {} })).error).toEqual({ code: "invalid_input" });
    expect((await relay.ask({ message_id: id(), kind: "call", tool: "order_status", arguments: { order_id: "nope" } })).error).toEqual({ code: "not_found" });
    expect((await relay.ask({ message_id: id(), kind: "mystery" })).error).toEqual({ code: "unknown_kind" });
    expect((await relay.ask({ message_id: id(), kind: "call", something: 1 })).error).toEqual({ code: "unrecognised_call" });
  });

  it("records every item with tokens and secrets redacted, and never logs the relay key", () => {
    const items = readFileSync(join(frontDoor.stateDir, "records", "runs", "relay", "items.jsonl"), "utf8");
    expect(items).toContain("submit_order");
    expect(items).not.toContain(FACTORY_TOKEN);
    expect(items).not.toContain(APP_TOKEN);
    expect(items).not.toContain("d29ybGQgd2ViaG9vayBzZWNyZXQ=");
    for (const line of frontDoor.logLines) expect(line).not.toContain(RELAY_KEY);
  });
});

describe("relay helpers", () => {
  it("finds the tool name and arguments wherever the item carries them", () => {
    expect(extractCall({ message_id: "m", kind: "call", tool: "describe" })).toEqual({ name: "describe", args: {} });
    expect(extractCall({ message_id: "m", kind: "call", payload: { name: "deliver", input: { a: 1 } } })).toEqual({ name: "deliver", args: { a: 1 } });
    expect(extractCall({ message_id: "m", kind: "call", body: JSON.stringify({ method: "tools/call", params: { name: "x", arguments: { b: 2 } } }) })).toEqual({
      name: "x",
      args: { b: 2 },
    });
  });

  it("redacts token, secret and key fields, also inside JSON strings", () => {
    expect(redact({ message_id: "m", world: { app_token: "t", mcp_url: "u" }, body: JSON.stringify({ inbound_secret: "s" }) })).toEqual({
      message_id: "m",
      world: { app_token: "<redacted>", mcp_url: "u" },
      body: JSON.stringify({ inbound_secret: "<redacted>" }),
    });
  });
});

describe("relay configuration", () => {
  it("starts on a relay key alone and takes the default Sim Hours relay address", () => {
    const options = frontDoorOptionsFromEnv({ SIMHOURS_RELAY_KEY: RELAY_KEY });
    expect(options.relay).toMatchObject({ url: "https://simhours.10academy.org/api/mcp/relay", key: RELAY_KEY });
    expect(options.secret).toMatch(/^whsec_/);
  });
});

describe("the relay backs off when Sim Hours fails (Sim Hours' Dec 19 advice: growing waits with a little randomness, up to ~30 s)", () => {
  it("waits about 1, 2, 4, 8, 16 s after each failure in a row, then holds at 30 s", async () => {
    const { pollBackoffMs } = await import("../src/relay/relay.js");
    const middle = () => 0.5; // no jitter
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((n) => pollBackoffMs(n, middle))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  });

  it("spreads each wait by up to a quarter either way, never beyond 30 s", async () => {
    const { pollBackoffMs } = await import("../src/relay/relay.js");
    expect(pollBackoffMs(3, () => 0)).toBe(3000);
    expect(pollBackoffMs(3, () => 1)).toBe(5000);
    expect(pollBackoffMs(9, () => 1)).toBe(30000);
  });
});
