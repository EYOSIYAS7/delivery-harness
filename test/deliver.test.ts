// Seam A: `deliver` routes each request_id once to the product's live version, and answers repeats from storage.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL, type FakeWorld } from "./fake-world.js";
import {
  connectSignedClient,
  disposeTestFrontDoor,
  postSigned,
  startTestFrontDoor,
  toolCallBody,
  waitForStatus,
  type TestFrontDoor,
} from "./seam-a.js";

let frontDoor: TestFrontDoor;
let client: Client;
let world: FakeWorld;
let productId: string;

beforeAll(async () => {
  world = createFakeWorld();
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: {
      order_id: "ord_deliver",
      run_id: "run_deliver",
      kind: "new_product",
      client_name: "Halden Trail",
      request_text: "A returns desk.",
      world: { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" },
      virtual_now: "2026-12-13T23:00:00Z",
    },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  const status = await waitForStatus(client, "ord_deliver", (s) => s.state === "live" || s.state === "failed", 20_000);
  expect(status.state).toBe("live");
}, 30_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(frontDoor);
});

function delivery(requestId: string, overrides: Record<string, unknown> = {}) {
  return {
    product_id: productId,
    request_id: requestId,
    kind: "ticket.created",
    virtual_now: "2026-12-14T13:05:00Z",
    payload: { ticket_id: "T-1", order_id: "HT-1001" },
    ...overrides,
  };
}

async function deliver(args: Record<string, unknown>) {
  const result = await client.callTool({ name: "deliver", arguments: args });
  expect(result.isError).toBeFalsy();
  return result.structuredContent as { request_id: string; status: string; served_by_version?: string; summary?: string };
}

const routed = (requestId: string) => frontDoor.logLines.filter((l) => l.startsWith(`deliver ${requestId}: routed to`)).length;

describe("deliver", () => {
  it("routes a delivery to the live version, which answers deferred without acting on the world", async () => {
    const callsBefore = world.calls.length;
    const started = performance.now();
    const answer = await deliver(delivery("req_1"));
    expect(performance.now() - started).toBeLessThan(60_000);

    expect(answer).toEqual({
      request_id: "req_1",
      status: "deferred",
      served_by_version: "1.0.0",
      summary: expect.stringMatching(/ticket T-1.*nothing was changed/i),
    });
    expect(answer.summary!.length).toBeLessThanOrEqual(2000);
    expect(world.calls.length).toBe(callsBefore);
    expect(routed("req_1")).toBe(1);
  });

  it("answers the same request_id again with the first answer and routes nothing", async () => {
    const first = await deliver(delivery("req_2"));
    const second = await deliver(delivery("req_2", { virtual_now: "2026-12-14T14:00:00Z" }));
    expect(second).toEqual(first);
    expect(routed("req_2")).toBe(1);
  });

  it("routes once when the same request_id arrives twice at the same time", async () => {
    const [a, b] = await Promise.all([deliver(delivery("req_3")), deliver(delivery("req_3"))]);
    expect(b).toEqual(a);
    expect(routed("req_3")).toBe(1);
  });

  it("answers a retry with the same webhook-id and a different body (new JSON-RPC id) with the first result", async () => {
    const first = await postSigned(frontDoor.url, toolCallBody("deliver", delivery("req_4")), { id: "msg_deliver_retry" });
    const retry = await postSigned(frontDoor.url, toolCallBody("deliver", delivery("req_4")), { id: "msg_deliver_retry" });
    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    const content = async (r: Response) => ((await r.json()) as { result: { structuredContent: unknown } }).result.structuredContent;
    expect(await content(retry)).toEqual(await content(first));
    expect(routed("req_4")).toBe(1);
  });

  it("routes a request_id again when a later run (a new product) sends it", async () => {
    await deliver(delivery("req_reused"));
    const submitted = await client.callTool({
      name: "submit_order",
      arguments: {
        order_id: "ord_deliver",
        run_id: "run_deliver_2",
        kind: "new_product",
        client_name: "Halden Trail",
        request_text: "A returns desk.",
        world: { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" },
        virtual_now: "2026-12-13T23:00:00Z",
      },
    });
    const secondProduct = (submitted.structuredContent as { product_id: string }).product_id;
    expect(secondProduct).not.toBe(productId);
    const status = await waitForStatus(client, "ord_deliver", (s) => s.state === "live" || s.state === "failed", 20_000);
    expect(status.state).toBe("live");

    const answer = await deliver(delivery("req_reused", { product_id: secondProduct }));
    expect(answer).toMatchObject({ request_id: "req_reused", status: "deferred", served_by_version: "1.0.0" });
    expect(routed("req_reused")).toBe(2);
  }, 30_000);

  it("rejects a delivery for a product the harness does not know, with a reason", async () => {
    const answer = await deliver(delivery("req_5", { product_id: "made-up-product" }));
    expect(answer).toEqual({ request_id: "req_5", status: "rejected", summary: expect.stringMatching(/no live version/i) });
  });
});
