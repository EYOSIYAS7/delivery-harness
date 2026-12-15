// Seam A: the release record's public addresses, /health/<product> and /webhooks/<product>, on the front door.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, WORLD_URL } from "./fake-world.js";
import {
  connectSignedClient,
  disposeTestFrontDoor,
  OTHER_SECRET,
  signHeaders,
  startTestFrontDoor,
  waitForStatus,
  type TestFrontDoor,
} from "./seam-a.js";

const WORLD_WEBHOOK_SECRET = `whsec_${Buffer.from("the world's webhook secret, test").toString("base64")}`;

let frontDoor: TestFrontDoor;
let client: Client;
let productId: string;

beforeAll(async () => {
  frontDoor = await startTestFrontDoor({ connectWorld: createFakeWorld().connect });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: {
      order_id: "ord_routes",
      run_id: "run_routes",
      kind: "new_product",
      client_name: "Halden Trail",
      request_text: "A returns desk.",
      world: {
        mcp_url: WORLD_URL,
        factory_token: FACTORY_TOKEN,
        app_token: APP_TOKEN,
        webhook_secret: WORLD_WEBHOOK_SECRET,
        inbound_url: "https://simhours.example.test/api/hooks/runs/run_routes",
        inbound_secret: OTHER_SECRET,
        expires_at: "2026-12-17T00:00:00Z",
      },
      virtual_now: "2026-12-13T23:00:00Z",
    },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  const status = await waitForStatus(client, "ord_routes", (s) => s.state === "live" || s.state === "failed", 20_000);
  expect(status.state).toBe("live");
}, 30_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(frontDoor);
});

const base = () => frontDoor.url.replace(/\/mcp$/, "");

describe("/health/<product>", () => {
  it("answers 200 for the live, healthy version, unsigned", async () => {
    const response = await fetch(`${base()}/health/${productId}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", product_id: productId, version: "1.0.0" });
  });

  it("answers 503 for a product with no live version", async () => {
    const response = await fetch(`${base()}/health/made-up-product`);
    expect(response.status).toBe(503);
  });
});

describe("/webhooks/<product>", () => {
  const approval = JSON.stringify({
    type: "approval.decided",
    timestamp: "2026-12-14T15:00:00Z",
    data: { approval_id: "apr_1", subject: "T-2", amount: 41200, decision: "approved", by: "tomas" },
  });

  const post = (product: string, body: string, secret: string, id = `msg_${Math.random()}`) =>
    fetch(`${base()}/webhooks/${product}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...signHeaders(body, { secret, id }) },
      body,
    });

  it("acknowledges a webhook signed with the order's webhook secret and records it", async () => {
    const response = await post(productId, approval, WORLD_WEBHOOK_SECRET, "msg_hook_1");
    expect(response.status).toBe(200);
    const lines = readFileSync(join(frontDoor.stateDir, "records", "webhooks", `${productId}.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.at(-1)).toMatchObject({ webhook_id: "msg_hook_1", type: "approval.decided", event_id: "apr_1", product_id: productId });
    expect(JSON.stringify(lines)).not.toContain(WORLD_WEBHOOK_SECRET.slice("whsec_".length));
  });

  it("refuses a webhook signed with another secret (the registration secret is not the world's)", async () => {
    expect((await post(productId, approval, OTHER_SECRET)).status).toBe(401);
  });

  it("answers 404 for a product it does not know", async () => {
    expect((await post("made-up-product", approval, WORLD_WEBHOOK_SECRET)).status).toBe(404);
  });
});
