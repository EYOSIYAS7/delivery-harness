// Seam A: after discovery the harness gates the reference desk and brings its first version live.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { FrontDoorOptions } from "../src/front-door.js";
import { APP_TOKEN, createFakeWorld, FACTORY_TOKEN, PRACTICE_CUSTOMER, PRACTICE_ORDER, WORLD_URL, type FakeWorld } from "./fake-world.js";
import {
  connectSignedClient,
  disposeTestFrontDoor,
  startTestFrontDoor,
  TEST_IDENTITY,
  TEST_PUBLIC_URL,
  waitForStatus,
  type TestFrontDoor,
} from "./seam-a.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BROKEN_DESK = fileURLToPath(new URL("./broken-desk.mjs", import.meta.url));

let frontDoor: TestFrontDoor | undefined;
let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
  await disposeTestFrontDoor(frontDoor);
  frontDoor = undefined;
});

function newProductOrder(orderId: string) {
  return {
    order_id: orderId,
    run_id: "run_1",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: "We sell outdoor gear online and get about 400 return and refund requests a week.",
    world: { mcp_url: WORLD_URL, factory_token: FACTORY_TOKEN, app_token: APP_TOKEN, expires_at: "2026-12-17T00:00:00Z" },
    virtual_now: "2026-12-14T09:00:00Z",
  };
}

const finished = (s: { state: string }) => s.state === "live" || s.state === "failed";

async function runOrder(world: FakeWorld, orderId: string, overrides: Partial<FrontDoorOptions> = {}) {
  frontDoor = await startTestFrontDoor({ connectWorld: world.connect, ...overrides });
  client = await connectSignedClient(frontDoor.url);
  const submitted = await client.callTool({ name: "submit_order", arguments: newProductOrder(orderId) });
  const productId = (submitted.structuredContent as { product_id: string }).product_id;
  const status = await waitForStatus(client, orderId, finished, 20_000);
  // The build stage also writes one line per commit (stage "implement/..."); these tests are about the stages.
  const ledger = readFileSync(join(frontDoor.stateDir, "records", "ledger", `${productId}.jsonl`), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => !String(l.stage).includes("/"));
  return { productId, status, ledger };
}

async function health(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

const GATE_STAGES = [
  "discover",
  "implement",
  "check",
  "build",
  "test-decisions",
  "test-practice-reset",
  "test-practice-smoke",
  "deploy-health",
  "deploy-release",
];

describe("a passing gate", () => {
  it("brings the first version live and marks the build complete with an honest release record", async () => {
    const world = createFakeWorld();
    const { productId, status } = await runOrder(world, "ord_live");

    expect(status.state).toBe("live");
    // order_status names the version only; the record goes to mark_build_complete.
    expect(status.release).toBe("1.0.0");
    const release = {
      product_id: productId,
      version: "1.0.0",
      repo_url: TEST_IDENTITY.repo_url,
      commit_sha: COMMIT,
      webhook_url: `${TEST_PUBLIC_URL}/webhooks/${productId}`,
      endpoints: { health: `${TEST_PUBLIC_URL}/health/${productId}` },
      notes: expect.stringMatching(/interim reference desk.*not a harness-built product/is),
    };
    const marks = world.callsTo("mark_build_complete");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ token: FACTORY_TOKEN, args: { order_id: "ord_live", release } });
    expect(Object.keys(marks[0]!.args).sort()).toEqual(["order_id", "release"]);

    // The live pointer names the new version, which answers its health check in its own process.
    const live = frontDoor!.liveVersion(productId);
    expect(live?.version).toBe("1.0.0");
    expect(await health(live!.url)).toMatchObject({ status: "ok", product_id: productId, version: "1.0.0" });
  });

  it("keeps the world's tool lists, view and smoke-test answers for the run, with no token or URL in them", async () => {
    const world = createFakeWorld();
    await runOrder(world, "ord_records");
    const dir = join(frontDoor!.stateDir, "records", "world", "run_1");
    for (const name of ["tools-factory", "tools-app", "view", "smoke"]) {
      const text = readFileSync(join(dir, `${name}.json`), "utf8");
      expect(text).not.toContain(FACTORY_TOKEN);
      expect(text).not.toContain(APP_TOKEN);
      expect(text).not.toContain(WORLD_URL);
    }
    const tools = JSON.parse(readFileSync(join(dir, "tools-factory.json"), "utf8")) as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toContain("mark_build_complete");
    // The app token only lists tools: once in discovery's opening reads, once after the release.
    expect(world.connections.filter((c) => c.token === APP_TOKEN)).toHaveLength(2);
  });

  it("skips the policy pages when the world offers no policy_list, and still passes the smoke test", async () => {
    const world = createFakeWorld({ withoutTools: ["policy_list"] });
    const { ledger } = await runOrder(world, "ord_no_policy");
    expect(world.callsTo("policy_list")).toHaveLength(0);
    const smoke = ledger.find((l) => l.stage === "test-practice-smoke")!;
    expect(smoke.outcome).toBe("passed");
    expect(String(smoke.note)).toMatch(/no policy_list/);
    expect(ledger.map((l) => l.stage)).toEqual(GATE_STAGES);
  });

  it("trusts Sim Hours' replayed flag, so an unknown channel still proves a repeated key is acted on once", async () => {
    const world = createFakeWorld({ withoutTools: ["policy_list"], simHoursTeamchat: { channels: [] } });
    const { ledger } = await runOrder(world, "ord_no_channel");
    const smoke = ledger.find((l) => l.stage === "test-practice-smoke")!;
    expect(smoke.outcome).toBe("passed");
    expect(String(smoke.note)).toMatch(/replayed/);
    expect(String(smoke.note)).toMatch(/channel_unknown/);
  });

  it("reads the post id inside Sim Hours' envelope when the channel exists", async () => {
    const world = createFakeWorld({ simHoursTeamchat: { channels: ["refund-approvals"] } });
    const { ledger } = await runOrder(world, "ord_envelope");
    const smoke = ledger.find((l) => l.stage === "test-practice-smoke")!;
    expect(smoke.outcome).toBe("passed");
    expect(String(smoke.note)).not.toMatch(/channel_unknown/);
  });

  it("tries practice_reset again when Sim Hours answers internal, and under the advisory gate releases anyway, saying so (attempt 15)", async () => {
    const internal = '{"data":null,"error":{"code":"internal","message":"the call failed; try again or ask an operator"},"ok":false}';
    const world = createFakeWorld({ failing: { practice_reset: internal } });
    const { status, ledger } = await runOrder(world, "ord_reset_internal", { gateAdvisory: true, practiceRetryDelaysMs: [1, 1, 1] });
    expect(world.callsTo("practice_reset")).toHaveLength(4);
    expect(status.state).toBe("live");
    expect(String(ledger.find((l) => l.stage === "test-practice-reset")!.note)).toMatch(/^PRACTICE CHECK DID NOT PASS \(advisory gate, not blocking/);
  });

  it("still fails the order on a practice failure when the gate is blocking", async () => {
    const world = createFakeWorld({ failing: { practice_reset: '{"error":{"code":"internal"}}' } });
    const { status } = await runOrder(world, "ord_reset_blocking", { practiceRetryDelaysMs: [1, 1, 1] });
    expect(status.state).toBe("failed");
    expect(world.callsTo("practice_reset")).toHaveLength(4);
  });

  it("reads no practice order in a world without payments_find_orders, though a practice customer is set (Larkspur, contract check)", async () => {
    const world = createFakeWorld({ withoutTools: ["payments_find_orders"] });
    const { status, ledger } = await runOrder(world, "ord_no_find", { smokeQuery: PRACTICE_CUSTOMER });
    expect(status.state).toBe("live");
    expect(world.callsTo("payments_find_orders")).toHaveLength(0);
    expect(String(ledger.find((l) => l.stage === "test-practice-smoke")!.note)).toMatch(/offers no payments_find_orders/);
  });

  it("records each gate stage in the ledger, in order", async () => {
    const { productId, ledger } = await runOrder(createFakeWorld(), "ord_ledger");
    expect(ledger.map((l) => l.stage)).toEqual(GATE_STAGES);
    for (const line of ledger) expect(line).toMatchObject({ product_id: productId, outcome: "passed", harness_commit: COMMIT });
    expect(String(ledger.find((l) => l.stage === "test-decisions")!.note)).toMatch(/12 of 12/);
    expect(String(ledger.find((l) => l.stage === "discover")!.note)).toMatch(/Read the brief/);
  });

  it("resets the practice services, reads the policy pages and checks a repeated idempotency key is not acted on twice", async () => {
    const world = createFakeWorld();
    const { ledger } = await runOrder(world, "ord_practice");

    // From the reset on: discovery's own sample reads (searches, chained gets) come before it.
    const practice = world.calls.slice(world.calls.findIndex((c) => c.tool === "practice_reset")).filter((c) =>
      ["practice_reset", "policy_list", "payments_find_orders", "payments_get_order", "teamchat_post"].includes(c.tool),
    );
    expect(practice.map((c) => c.tool)).toEqual(["practice_reset", "policy_list", "teamchat_post", "teamchat_post"]);
    const [first, second] = world.callsTo("teamchat_post");
    expect(first!.args.channel).toBe("refund-approvals");
    expect(first!.args.idempotency_key).toBe(second!.args.idempotency_key);
    expect(String(ledger.find((l) => l.stage === "test-practice-smoke")!.note)).toMatch(/no practice customer is set/);
    // The harness builds and tests with the factory token only; the app token makes no calls.
    expect(world.calls.every((c) => c.token === FACTORY_TOKEN)).toBe(true);
  });

  it("reads a practice order too when a practice customer is set", async () => {
    const world = createFakeWorld();
    const { status } = await runOrder(world, "ord_query", { smokeQuery: PRACTICE_CUSTOMER });
    expect(status.state).toBe("live");
    const afterReset = world.calls.slice(world.calls.findIndex((c) => c.tool === "practice_reset"));
    expect(afterReset.filter((c) => c.tool === "payments_find_orders").map((c) => c.args)).toEqual([{ query: PRACTICE_CUSTOMER }]);
    expect(afterReset.filter((c) => c.tool === "payments_get_order").map((c) => c.args)).toEqual([{ order_id: PRACTICE_ORDER.order_id }]);
  });

  it("runs the desk on its own local port with one product store per product", async () => {
    const { productId } = await runOrder(createFakeWorld(), "ord_port");
    const live = frontDoor!.liveVersion(productId)!;
    expect(new URL(live.url).hostname).toBe("127.0.0.1");
    expect(new URL(live.url).port).not.toBe(new URL(frontDoor!.url).port);
    const answer = await health(live.url);
    expect(String(answer.product_store)).toBe(join(frontDoor!.stateDir, "products", `${productId}.db`));
    expect(String(answer.scaffolding)).toMatch(/interim reference desk/i);
  });

  it("stops the desk with the harness and starts the live version again on the next start", async () => {
    const world = createFakeWorld();
    const { productId } = await runOrder(world, "ord_restart");
    const before = frontDoor!.liveVersion(productId)!;

    await client!.close();
    client = undefined;
    frontDoor = await frontDoor!.restart();
    await expect(fetch(`${before.url}/health`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();

    const after = frontDoor.liveVersion(productId);
    expect(after?.version).toBe("1.0.0");
    expect(await health(after!.url)).toMatchObject({ status: "ok", version: "1.0.0" });
    expect(world.callsTo("mark_build_complete")).toHaveLength(1);
  });
});

describe("a failing gate", () => {
  it.each([
    {
      name: "the harness tree has uncommitted changes",
      stage: "build",
      overrides: { checkSource: () => "the harness tree has uncommitted changes" },
      note: /uncommitted changes/,
    },
    { name: "the harness commit is unknown", stage: "build", overrides: { commit: "unknown" }, note: /commit is unknown/ },
    {
      name: "the harness has no repository URL",
      stage: "build",
      overrides: { identity: { ...TEST_IDENTITY, repo_url: "" } },
      note: /repository URL/,
    },
    {
      name: "the harness has no public https address",
      stage: "build",
      overrides: { publicUrl: "" },
      note: /HARNESS_PUBLIC_URL/,
    },
    {
      name: "the public address is not https",
      stage: "build",
      overrides: { publicUrl: "http://harness.example.test" },
      note: /HARNESS_PUBLIC_URL/,
    },
    {
      name: "a decision test fails",
      stage: "test-decisions",
      overrides: { deskCommand: [process.execPath, BROKEN_DESK, "--fail=decisions"] },
      note: /E9.*amountCents/,
    },
    { name: "practice_reset fails", stage: "test-practice-reset", world: { failing: { practice_reset: "practice copy unavailable" } }, note: /practice copy unavailable/ },
    { name: "the policy pages cannot be read", stage: "test-practice-smoke", world: { failing: { policy_list: "policy pages down" } }, note: /policy pages down/ },
    {
      name: "the practice order cannot be read",
      stage: "test-practice-smoke",
      overrides: { smokeQuery: PRACTICE_CUSTOMER },
      world: { failing: { payments_get_order: "payments down" } },
      note: /payments down/,
    },
    {
      name: "a repeated idempotency key is acted on twice",
      stage: "test-practice-smoke",
      world: { ignoresIdempotencyKeys: true },
      note: /idempotency key.*twice/i,
    },
    {
      name: "a repeated idempotency key is acted on twice (Sim Hours' envelope says it was not replayed)",
      stage: "test-practice-smoke",
      world: { simHoursTeamchat: { channels: [] }, ignoresIdempotencyKeys: true },
      note: /idempotency key.*twice/i,
    },
    {
      name: "team chat gives no post id, so a repeat cannot be told from a new post",
      stage: "test-practice-smoke",
      world: { postsWithoutIds: true },
      note: /could not tell/i,
    },
    {
      name: "the version fails its health check",
      stage: "deploy-health",
      overrides: { deskCommand: [process.execPath, BROKEN_DESK, "--fail=health"] },
      note: /health/,
    },
    {
      name: "mark_build_complete is refused",
      stage: "deploy-release",
      world: { failing: { mark_build_complete: "release refused" } },
      note: /release refused/,
    },
  ])("$name → the order ends failed with a note, and nothing is marked complete or live", async (scenario) => {
    const world = createFakeWorld(scenario.world ?? {});
    const { productId, status, ledger } = await runOrder(world, "ord_fail", scenario.overrides as Partial<FrontDoorOptions>);

    expect(status.state).toBe("failed");
    expect(status.stage).toBe(scenario.stage);
    expect(status.note).toMatch(scenario.note);
    expect(status.release).toBeUndefined();
    expect(frontDoor!.liveVersion(productId)).toBeUndefined();
    const marked = world.callsTo("mark_build_complete");
    expect(marked.length).toBe(scenario.stage === "deploy-release" ? 1 : 0);

    // The ledger stops at the failing stage, recorded as failed.
    expect(ledger.map((l) => l.stage)).toEqual(GATE_STAGES.slice(0, GATE_STAGES.indexOf(scenario.stage) + 1));
    expect(ledger.at(-1)).toMatchObject({ stage: scenario.stage, outcome: "failed" });
  });
});
