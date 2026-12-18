import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  connectSignedClient,
  disposeTestFrontDoor,
  orderStatus,
  startTestFrontDoor,
  waitForStatus,
  type TestFrontDoor,
} from "./seam-a.js";
import { scriptedModels } from "./scripted-models.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, latch, WORLD_URL } from "./fake-world.js";

let frontDoor: TestFrontDoor | undefined;
let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
  await disposeTestFrontDoor(frontDoor);
  frontDoor = undefined;
});

function newProductOrder(orderId: string, overrides: Record<string, unknown> = {}) {
  return {
    order_id: orderId,
    run_id: "run_1",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: "We sell outdoor gear online and get about 400 return and refund requests a week.",
    world: { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" },
    virtual_now: "2026-12-14T09:00:00Z",
    ...overrides,
  };
}

describe("submit_order", () => {
  it("answers accepted with a product_id within 10 s", async () => {
    frontDoor = await startTestFrontDoor();
    client = await connectSignedClient(frontDoor.url);

    const started = performance.now();
    const result = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_1") });
    expect(performance.now() - started).toBeLessThan(10_000);

    expect(result.isError).toBeFalsy();
    const answer = result.structuredContent as { accepted: boolean; product_id: string; message: string };
    expect(answer.accepted).toBe(true);
    expect(answer.product_id).toMatch(/^halden-trail-/);
    expect(typeof answer.message).toBe("string");
  });

  it("treats the same order_id sent twice as one order", async () => {
    const world = createFakeWorld();
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);

    const [first, second] = await Promise.all([
      client.callTool({ name: "submit_order", arguments: newProductOrder("ord_twice") }),
      client.callTool({ name: "submit_order", arguments: newProductOrder("ord_twice") }),
    ]);
    const third = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_twice") });
    const ids = [first, second, third].map((r) => (r.structuredContent as { product_id: string }).product_id);
    expect(new Set(ids).size).toBe(1);
    // Check contract's idempotent rule: a repeat returns exactly the first answer.
    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(third.structuredContent).toEqual(first.structuredContent);

    const done = await waitForStatus(client, "ord_twice", (s) => s.stage !== "discover" && s.state !== "queued");
    expect(done.state).not.toBe("discovering");
    // Discovery ran once: every question was asked exactly once.
    const asked = world.questions().map((q) => `${q.persona_id}:${q.question}`);
    expect(new Set(asked).size).toBe(asked.length);
  });
});

describe("a second run that reuses the order_id (Sim Hours sends check-order-1 on every run)", () => {
  it("is a new order with its own product, its own discovery and its own conversation file", async () => {
    const world = createFakeWorld();
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
    const ended = (s: { state: string }) => s.state === "live" || s.state === "failed";

    const first = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_same", { run_id: "run_a" }) });
    const firstDone = await waitForStatus(client, "ord_same", ended, 20_000);
    const askedInFirst = world.questions().length;
    expect(askedInFirst).toBeGreaterThan(0);

    const second = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_same", { run_id: "run_b" }) });
    const productA = (first.structuredContent as { product_id: string }).product_id;
    const productB = (second.structuredContent as { product_id: string }).product_id;
    expect(productB).not.toBe(productA);

    // order_status names only the order_id: it answers for the newest run's order.
    await waitForStatus(client, "ord_same", (s) => ended(s) && world.questions().length > askedInFirst, 20_000);
    const secondDone = await orderStatus(client, "ord_same");
    expect(secondDone.state).toBe(firstDone.state);
    // The second run asked every question again, in its own conversation file.
    expect(world.questions().length).toBe(2 * askedInFirst);
    for (const run of ["run_a", "run_b"]) {
      expect(existsSync(join(frontDoor.stateDir, "records", "conversations", run, "ord_same.jsonl"))).toBe(true);
    }
  }, 60_000);

  it("still answers a repeat within one run exactly as the first time", async () => {
    const world = createFakeWorld();
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
    const a = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_rep", { run_id: "run_x" }) });
    const b = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_rep", { run_id: "run_x" }) });
    expect(b.structuredContent).toEqual(a.structuredContent);
  });
});

describe("a contract-check order (synthetic world)", () => {
  it("ends failed with a plain note and never connects to a world whose mcp_url is not https", async () => {
    const world = createFakeWorld();
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
    const synthetic = { mcp_url: "synthetic://contract-check", factory_token: "x", app_token: "y", expires_at: "2026-12-17T00:00:00Z" };

    const result = await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_synthetic", { world: synthetic }) });
    expect((result.structuredContent as { accepted: boolean }).accepted).toBe(true);

    const status = await waitForStatus(client, "ord_synthetic", (s) => s.state === "failed");
    expect(status.note).toMatch(/no reachable world/i);
    expect(status.stage).toBeUndefined();
    expect(world.connections).toHaveLength(0);
  });
});

describe("order_status", () => {
  it("answers within 5 s and moves from queued through discovering as stages run", async () => {
    const held = latch();
    const world = createFakeWorld({ personas: { tomas: async () => (await held.wait, "Finance answer.") } });
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);

    await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_status") });
    const started = performance.now();
    const first = await orderStatus(client, "ord_status");
    expect(performance.now() - started).toBeLessThan(5000);
    expect(["queued", "discovering"]).toContain(first.state);
    expect(first.release).toBeUndefined();

    const discovering = await waitForStatus(client, "ord_status", (s) => s.state === "discovering");
    expect(discovering.stage).toBe("discover");
    expect(discovering.note).not.toBe("");
    expect(discovering.release).toBeUndefined();

    held.open();
    const after = await waitForStatus(client, "ord_status", (s) => s.state !== "discovering");
    expect(after.state).not.toBe("queued");
  });

  it("answers an error for an order it never received", async () => {
    frontDoor = await startTestFrontDoor();
    client = await connectSignedClient(frontDoor.url);
    const result = await client.callTool({ name: "order_status", arguments: { order_id: "ord_unknown" } });
    expect(result.isError).toBe(true);
  });
});

async function runDiscovery(world = createFakeWorld(), orderId = "ord_disc", timeoutMs = 5000) {
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({ name: "submit_order", arguments: newProductOrder(orderId) });
  const productId = (submitted.structuredContent as { product_id: string }).product_id;
  const status = await waitForStatus(client, orderId, (s) => s.state !== "queued" && s.state !== "discovering", timeoutMs);
  return { world, productId, status, records: join(frontDoor.stateDir, "records") };
}

function readLines(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("the ledger", () => {
  it("appends one line per stage run with product, stage, harness, model, tokens, cost, time, outcome and commit", async () => {
    const { productId, records } = await runDiscovery(createFakeWorld(), "ord_ledger");
    const lines = readLines(join(records, "ledger", `${productId}.jsonl`));
    // Discovery ran once; the gate's stages follow it (test/gate.test.ts).
    expect(lines.filter((l) => l.stage === "discover")).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toMatchObject({
      product_id: productId,
      order_id: "ord_ledger",
      stage: "discover",
      harness: "chat-api",
      model: "scripted-model",
      // Two planner calls, the mold call and the sample call (100 in, 50 out each).
      tokens: expect.any(Number),
      cost_usd: expect.any(Number),
      outcome: "passed",
      harness_commit: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(Date.parse(String(line.started_at))).toBeLessThanOrEqual(Date.parse(String(line.finished_at)));
    expect(typeof line.duration_ms).toBe("number");
  });
});

describe("the world client", () => {
  it("fails the order with a note when the world cannot be reached", async () => {
    const { status } = await runDiscovery(createFakeWorld({ unreachable: true }), "ord_noworld");
    expect(status.state).toBe("failed");
    expect(status.note).toMatch(/cannot reach world/);
    expect(status.note).not.toContain(FACTORY_TOKEN);
  });
});

describe("records", () => {
  it("keeps orders whose ids differ only in unusual characters in separate files", async () => {
    const world = createFakeWorld();
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
    for (const id of ["ord/a", "ord_a"]) {
      await client.callTool({ name: "submit_order", arguments: newProductOrder(id) });
      await waitForStatus(client, id, (s) => s.state !== "queued" && s.state !== "discovering");
    }
    const dir = join(frontDoor.stateDir, "records", "conversations", "run_1");
    const files = readdirSync(dir);
    expect(files).toHaveLength(2);
    for (const file of files) {
      const orderIds = new Set(readLines(join(dir, file)).map((l) => l.order_id));
      expect(orderIds.size).toBe(1);
    }
  });
});

describe("restarts", () => {
  it("resumes discovery after a restart without asking answered questions again", async () => {
    const held = latch();
    let stalled = false;
    const world = createFakeWorld({
      personas: { ivy: async () => (stalled ? "Ivy answers." : (await held.wait, "Ivy answers.")) },
    });
    const models = scriptedModels({ questions: 4 });
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect, models: models.router });
    client = await connectSignedClient(frontDoor.url);
    await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_restart") });
    while (!world.questions().some((q) => q.persona_id === "ivy")) await new Promise((r) => setTimeout(r, 10));
    const answeredBefore = world.questions().filter((q) => q.persona_id !== "ivy").map((q) => q.question);
    expect(answeredBefore).toHaveLength(2);

    await client.close();
    stalled = true;
    const closing = frontDoor.restart({ models: models.router });
    held.open();
    frontDoor = await closing;
    client = await connectSignedClient(frontDoor.url);

    const status = await waitForStatus(client, "ord_restart", (s) => s.state !== "discovering" && s.state !== "queued");
    expect(status.note).not.toMatch(/no answers/);
    const texts = world.questions().map((q) => q.question);
    // Questions answered before the restart are not asked again; the one cut off mid-way is.
    for (const q of answeredBefore) expect(texts.filter((t) => t === q)).toHaveLength(1);
    expect(texts.length).toBeGreaterThan(3);
    expect(existsSync(join(frontDoor.stateDir, "records", "ledger"))).toBe(true);
  });
});
