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

describe("discovery", () => {
  it("asks Rosa, Tomás, Ivy and Sam the fixed questions through ask_person with the factory token", async () => {
    const { world } = await runDiscovery();
    const questions = world.questions();

    expect(new Set(questions.map((q) => q.persona_id))).toEqual(new Set(["rosa", "tomas", "ivy", "sam"]));
    expect(questions.length).toBeGreaterThanOrEqual(12);
    expect(questions.length).toBeLessThanOrEqual(30);
    for (const q of questions) {
      expect(q.token).toBe(FACTORY_TOKEN);
      expect(q.question.length).toBeLessThanOrEqual(500);
    }
    // Every world call carried the factory token, never the app token.
    expect(world.calls.every((c) => c.token === FACTORY_TOKEN)).toBe(true);

    const to = (persona: string) => questions.filter((q) => q.persona_id === persona).map((q) => q.question).join("\n");
    expect(to("rosa")).toMatch(/more than 3 returns/i);
    expect(to("rosa")).toMatch(/count/i);
    expect(to("tomas")).toMatch(/exactly \$250/);
    expect(to("tomas")).toMatch(/\$150/);
    expect(to("tomas")).toMatch(/rejects? an approval/i);
    expect(to("tomas")).toMatch(/\$8/);
    expect(to("ivy")).toMatch(/day 45/i);
    expect(to("ivy")).toMatch(/day 30/i);
    expect(to("ivy")).toMatch(/gift/i);
    expect(to("ivy")).toMatch(/kit/i);
    expect(to("ivy")).toMatch(/signed/i);
    expect(to("sam")).toMatch(/503/);
    expect(to("sam")).toMatch(/customer's answer/i);
    expect(to("sam")).toMatch(/other kinds of deliveries or scheduled jobs/i);
    expect(to("sam")).toMatch(/label.*charge|charge.*label/i);
    expect(to("sam")).toMatch(/time zone/i);
  });

  it("asks a question that failed once again, and gives up on a persona who never answers", async () => {
    let samCalls = 0;
    const world = createFakeWorld({
      personas: {
        sam: () => {
          samCalls += 1;
          throw new Error("persona unavailable");
        },
        ivy: (() => {
          let first = true;
          return (q: string) => {
            if (first) {
              first = false;
              throw new Error("temporary failure");
            }
            return `Ivy: ${q.slice(0, 10)}`;
          };
        })(),
      },
    });
    // Each failed question waits before its second try, so this order takes a few seconds.
    const { status } = await runDiscovery(world, "ord_flaky", 15_000);
    // Discovery gave up on Sam, passed on the other answers, and the order went on through the gate.
    expect(status.note).not.toMatch(/no answers/i);
    const end = await waitForStatus(client!, "ord_flaky", (s) => s.state === "live" || s.state === "failed", 15_000);
    expect(end.state).toBe("live");
    const ivyQuestions = world.questions().filter((q) => q.persona_id === "ivy");
    expect(new Set(ivyQuestions.map((q) => q.question)).size).toBe(ivyQuestions.length - 1);
    expect(samCalls).toBe(2 * new Set(world.questions().filter((q) => q.persona_id === "sam").map((q) => q.question)).size);
    expect(world.questions().length).toBeLessThanOrEqual(60);
  });
});

function readLines(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("conversation record", () => {
  it("appends every question and answer to the order's conversation file as it happens", async () => {
    const held = latch();
    const world = createFakeWorld({
      personas: { ivy: async (q) => (q.includes("day 45") ? (await held.wait, "Yes, day 45 is still a full refund.") : "Ivy answers.") },
    });
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
    await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_conv") });
    const file = join(frontDoor.stateDir, "records", "conversations", "run_1", "ord_conv.jsonl");

    // While Ivy is still thinking about day 45, everything before it is already on file.
    const until = Date.now() + 5000;
    while (world.questions().filter((q) => q.question.includes("day 45")).length === 0 && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const midway = readLines(file);
    const lastLine = midway.at(-1)!;
    expect(lastLine).toMatchObject({ type: "question", persona_id: "ivy" });
    expect(String(lastLine.question)).toContain("day 45");
    const answeredSoFar = midway.filter((l) => l.type === "answer");
    expect(answeredSoFar.length).toBe(world.questions().length - 1);

    held.open();
    await waitForStatus(client, "ord_conv", (s) => s.state !== "discovering" && s.state !== "queued");
    const lines = readLines(file);
    const questions = lines.filter((l) => l.type === "question");
    const answers = lines.filter((l) => l.type === "answer");
    expect(questions.map((q) => q.question)).toEqual(world.questions().map((q) => q.question));
    expect(answers).toHaveLength(questions.length);
    expect(answers.find((a) => String(a.answer).includes("day 45"))).toMatchObject({ persona_id: "ivy", order_id: "ord_conv" });
    // Each answer follows its own question.
    for (const answer of answers) {
      const index = lines.indexOf(answer);
      expect(lines[index - 1]).toMatchObject({ type: "question", question_id: answer.question_id });
    }
  });
});

describe("the mold", () => {
  function moldFor(records: string, productId: string): string {
    const dir = join(records, "molds", productId);
    const files = readdirSync(dir);
    expect(files).toEqual(["v1.md"]);
    return readFileSync(join(dir, "v1.md"), "utf8");
  }

  function section(mold: string, title: string): string {
    const start = mold.indexOf(`### ${title}`);
    expect(start, `mold has a section "${title}"`).toBeGreaterThanOrEqual(0);
    const end = mold.indexOf("\n### ", start + 1);
    return mold.slice(start, end === -1 ? undefined : end);
  }

  it("records each rule with the persona answer behind it", async () => {
    const world = createFakeWorld({
      personas: {
        ivy: (q) =>
          q.includes("gift") ? "Gift recipients get store credit only. Kit parts are refunded by list-price share." : "Ivy answers.",
      },
    });
    const { productId, records } = await runDiscovery(world, "ord_mold");
    const mold = moldFor(records, productId);

    const r8 = section(mold, "R8 Gifts");
    expect(r8).toContain("A gift recipient gets store credit only.");
    expect(r8).toContain("Ivy Chen");
    expect(r8).toContain("Gift recipients get store credit only. Kit parts are refunded by list-price share.");
    expect(r8).toMatch(/confirmed by Ivy/);
    expect(mold).toContain("ord_mold");
  });

  it("marks defaults with their reason, and lets a clear persona answer replace one", async () => {
    const world = createFakeWorld({
      personas: {
        rosa: (q) => (q.includes("more than 3 returns") ? "No, only the earlier returns count." : "Rosa answers."),
        tomas: (q) => (q.includes("rejects") ? "Mm, we'd have to think about that." : "Tomás answers."),
      },
    });
    const { productId, records } = await runDiscovery(world, "ord_defaults");
    const mold = moldFor(records, productId);

    const r11 = section(mold, 'Does "more than 3 returns in 90 days" count the current return?');
    expect(r11).toContain("**Default:**");
    expect(r11).toContain("*Reason:*");
    expect(r11).toMatch(/Decided by Rosa:\*\* No: only earlier returns count/);

    const rejected = section(mold, "What happens when finance rejects an approval?");
    expect(rejected).toContain("**Default:** Hand the ticket to a person");
    expect(rejected).toContain("*Reason:*");
    expect(rejected).toContain("we'd have to think about that");
    expect(rejected).toMatch(/Default stands/);
  });

  it("reads ordinary answers to open decisions the way they were meant", async () => {
    const world = createFakeWorld({
      personas: {
        rosa: (q) => (q.includes("more than 3 returns") ? "No, it does not include the current one." : "Rosa answers."),
        tomas: (q) =>
          q.includes("approval limit for a single refund")
            ? "Anything above $250 needs approval; exactly $250 does not wait, and the same goes for $150."
            : "Tomás answers.",
        ivy: (q) =>
          q.includes("wrong item") ? "Offer a replacement first; refund straight away only if it is out of stock." : "Ivy answers.",
      },
    });
    const { productId, records } = await runDiscovery(world, "ord_readings");
    const mold = moldFor(records, productId);

    expect(section(mold, 'Does "more than 3 returns in 90 days" count the current return?')).toMatch(/Decided by Rosa:\*\* No/);
    expect(section(mold, "Is the approval limit inclusive (also at $150 after a change)?")).toMatch(/Decided by Tomás:\*\* Inclusive/);
    expect(section(mold, "Wrong item sent")).toMatch(/Decided by Ivy:\*\* Offer a replacement first/);
    expect(section(mold, "R10 Approval")).not.toContain("Contradiction");
  });

  it("names the services from the world's own tool list", async () => {
    const { productId, records } = await runDiscovery(createFakeWorld(), "ord_services");
    const services = section(moldFor(records, productId).replace("## Services", "### Services"), "Services");
    expect(services).toContain("`ask_person`");
    expect(services).toContain("`mark_build_complete`");
  });

  it("keeps both versions where a persona contradicts the brief, and the persona wins", async () => {
    const world = createFakeWorld({
      personas: {
        tomas: (q) =>
          q.includes("approval limit for a single refund")
            ? "Our limit is $200 now; anything above $200 needs approval."
            : "Tomás answers.",
      },
    });
    const { productId, records } = await runDiscovery(world, "ord_contra");
    const mold = moldFor(records, productId);

    const r10 = section(mold, "R10 Approval");
    expect(r10).toContain("above $250"); // the brief's version, kept
    expect(r10).toContain("Our limit is $200 now"); // the persona's version
    expect(r10).toMatch(/Contradiction, persona wins:\*\* Tomás stated \$200 where the brief says \$250/);
    // A rule the persona agrees with is not a contradiction.
    expect(section(mold, "R7 Incomplete returns")).not.toContain("Contradiction");
  });
});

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
      harness: "delivery-harness",
      model: "none",
      tokens: 0,
      cost_usd: 0,
      outcome: "passed",
      commit: "0123456789abcdef0123456789abcdef01234567",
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
    frontDoor = await startTestFrontDoor({ connectWorld: world.connect });
    client = await connectSignedClient(frontDoor.url);
    await client.callTool({ name: "submit_order", arguments: newProductOrder("ord_restart") });
    while (!world.questions().some((q) => q.persona_id === "ivy")) await new Promise((r) => setTimeout(r, 10));
    const askedBefore = world.questions().length;

    await client.close();
    stalled = true;
    const closing = frontDoor.restart();
    held.open();
    frontDoor = await closing;
    client = await connectSignedClient(frontDoor.url);

    const status = await waitForStatus(client, "ord_restart", (s) => s.state !== "discovering" && s.state !== "queued");
    expect(status.note).not.toMatch(/no answers/);
    const texts = world.questions().map((q) => q.question);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts.length).toBeGreaterThan(askedBefore);
    expect(existsSync(join(frontDoor.stateDir, "records", "ledger"))).toBe(true);
  });
});
