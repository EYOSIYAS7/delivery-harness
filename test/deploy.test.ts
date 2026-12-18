// Issue 09: the built product is what goes live. Its version runs from a checkout of its own at the commit the checks
// passed on, the release record names the product repository and that commit, and every delivery is answered by it.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gateStages, type GateOptions } from "../src/gate/gate-stages.js";
import { Records, safeName } from "../src/records.js";
import type { Order } from "../src/orders/order-store.js";
import { CaseWorld } from "../src/examiner/case-world.js";
import { CheckServices } from "../src/examiner/check-services.js";
import { DeskProcesses } from "../src/versions/desk-processes.js";
import { bwrapArgs, bwrapAvailable } from "../src/models/sandbox.js";
import { VersionStore } from "../src/versions/version-store.js";
import { LocalRepos } from "./fake-repos.js";
import { createLarkspurWorld, LARKSPUR_APP_TOKEN, LARKSPUR_FACTORY_TOKEN, LARKSPUR_WORLD_URL, type LarkspurWorld } from "./fake-larkspur-world.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";

let door: TestFrontDoor;
let client: Client;
let world: LarkspurWorld;
let repos: LocalRepos;
let productId: string;

const deliver = async (c: Client, args: Record<string, unknown>) => {
  const result = await c.callTool({ name: "deliver", arguments: args });
  expect(result.isError).toBeFalsy();
  return result.structuredContent as { request_id: string; status: string; served_by_version?: string; summary?: string };
};
const delivery = (request_id: string, extra: Record<string, unknown> = {}) => ({
  product_id: productId, request_id, kind: "ticket.created", virtual_now: "2026-12-14T09:30:00Z", payload: { ticket_id: "LK-5001" }, ...extra,
});

beforeAll(async () => {
  world = createLarkspurWorld();
  repos = new LocalRepos(join(mkdtempSync(join(tmpdir(), "deploy-repos-")), "repos"));
  door = await startTestFrontDoor({ connectWorld: world.connect, repos, deploy: "built" });
  client = await connectSignedClient(door.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: {
      order_id: "lk-deploy", run_id: "run_deploy", kind: "new_product", client_name: "Larkspur Pantry", request_text: "Build a box desk.",
      world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
      virtual_now: "2026-12-13T18:00:00Z",
    },
  });
  productId = (submitted.structuredContent as { product_id: string }).product_id;
  const done = await waitForStatus(client, "lk-deploy", (s) => s.state === "live" || s.state === "failed", 40_000);
  if (done.state !== "live") console.log(JSON.stringify(done), door.logLines.slice(-12).join("\n"));
  expect(done.state).toBe("live");
}, 60_000);

afterAll(async () => {
  await client?.close();
  await disposeTestFrontDoor(door);
});

describe("a built product goes live", () => {
  it("names the product repository and the commit the checks passed on in the release record", () => {
    const [call] = world.callsTo("mark_build_complete");
    const release = call!.args.release as Record<string, string>;
    const build = JSON.parse(readFileSync(join(door.stateDir, "records", "runs", "builds", productId, "run_deploy.json"), "utf8")) as { commit: string; checked_commit: string; repo_url: string };
    expect(release).toMatchObject({ product_id: productId, version: "1.0.0", repo_url: repos.repoUrl("larkspur-pantry"), commit_sha: build.commit });
    expect(release.repo_url).not.toBe(TEST_HARNESS_REPO);
    expect(build.checked_commit).toBe(build.commit);
    // The commit is on the product repository's run branch, as the App's work, not a harness commit.
    expect(repos.log("larkspur-pantry", "run/run_deploy")[0]!.sha).toBe(build.commit);
    expect(release.notes).toMatch(/Built by the delivery harness .* order lk-deploy, run run_deploy; branch run\/run_deploy\. Gate: the product's own tests passed; \d+ examiner checks passed after 0 repair rounds/);
    expect(release.notes).not.toMatch(/reference desk/i);
  });

  it("runs from a checkout of its own at that commit, not from the build's working copy", () => {
    const dir = join(door.stateDir, "versions", safeName(productId), safeName("1.0.0"));
    expect(existsSync(join(dir, "src", "product.ts"))).toBe(true);
    const build = JSON.parse(readFileSync(join(door.stateDir, "records", "runs", "builds", productId, "run_deploy.json"), "utf8")) as { commit: string };
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir }).toString().trim()).toBe(build.commit);
    expect(door.logLines.some((l) => l.includes(`desk ${productId} 1.0.0: listening at`))).toBe(true);
  });

  it("answers each delivery with the built product's own answer, attributed to its version, and routes a repeat once", async () => {
    const first = await deliver(client, delivery("req_a"));
    expect(first).toMatchObject({ request_id: "req_a", status: "handled", served_by_version: "1.0.0", summary: "Handled ticket.created under rule R1." });
    const again = await deliver(client, delivery("req_a", { virtual_now: "2026-12-14T10:00:00Z" }));
    expect(again).toEqual(first);
    expect(door.logLines.filter((l) => l.startsWith("deliver req_a: routed to"))).toHaveLength(1);
    const report = await deliver(client, delivery("req_b", { kind: "schedule.packing_report", payload: { week: "2026-W51" }, virtual_now: "2026-12-14T09:00:00Z" }));
    expect(report).toMatchObject({ status: "handled", served_by_version: "1.0.0", summary: "Handled schedule.packing_report under rule R1." });
  });

  it("writes every delivery to deliveries/ with the version that served it", () => {
    const lines = readFileSync(join(door.stateDir, "records", "deliveries", `${productId}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { request_id: string; served_by_version: string | null; status: string; answered: string });
    expect(lines.map((l) => l.request_id)).toEqual(expect.arrayContaining(["req_a", "req_b"]));
    expect(lines.filter((l) => ["req_a", "req_b"].includes(l.request_id)).every((l) => l.served_by_version === "1.0.0")).toBe(true);
  });

  it("starts the live version again from its checkout after a restart", async () => {
    await client.close();
    door = await door.restart({ repos, deploy: "built" });
    client = await connectSignedClient(door.url);
    expect(door.liveVersion(productId)).toMatchObject({ version: "1.0.0" });
    expect(await deliver(client, delivery("req_after"))).toMatchObject({ status: "handled", served_by_version: "1.0.0" });
  }, 30_000);
});

const TEST_HARNESS_REPO = "https://example.test/harness";

describe("the gate's build stage for a built product", () => {
  const order = (): Order => ({
    orderId: "o1", runId: "r1", kind: "new_product", productId: "larkspur-pantry-12345678", clientName: "Larkspur Pantry", requestText: "x",
    virtualNow: "2026-12-13T18:00:00Z", world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
    state: "building", stage: "build", note: "", release: null,
  });
  const setup = (record: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "gate-built-"));
    const records = new Records(join(dir, "records"));
    const tree = join(dir, "builds", "larkspur-pantry-12345678");
    execFileSync("git", ["init", "-q", tree]);
    execFileSync("git", ["-C", tree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]);
    const head = execFileSync("git", ["-C", tree, "rev-parse", "HEAD"]).toString().trim();
    records.writeBuild("larkspur-pantry-12345678", "r1", { repo_url: "https://github.com/x/larkspur-pantry", branch: "run/r1", commit: head, tests_passed: true, checked_commit: head, ...record, ...(record.commit === "HEAD" ? { commit: head } : {}) });
    const options = { versions: new VersionStore(new DatabaseSync(":memory:")), desks: { stop: async () => undefined }, buildsDir: join(dir, "builds"), versionsDir: join(dir, "versions"), deploy: "built", transport: "relay", publicUrl: "" } as unknown as GateOptions;
    const ctx = { order: order(), records, world: undefined, connectWorld: undefined, stopping: () => false } as never;
    return { build: gateStages(options)[0]!, ctx, tree, head };
  };

  it("passes a commit that passed its tests and its checks and has not moved", async () => {
    const { build, ctx, head } = setup({});
    expect(await build.run(ctx)).toMatchObject({ outcome: "passed", note: expect.stringContaining(`at ${head.slice(0, 7)}`) });
  });

  it("refuses a product whose own tests failed", async () => {
    const { build, ctx } = setup({ tests_passed: false });
    expect(await build.run(ctx)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/own tests did not pass/) });
  });

  it("refuses a commit the checks have not passed on", async () => {
    const { build, ctx } = setup({ checked_commit: undefined });
    expect(await build.run(ctx)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/checks have not passed on this commit/) });
  });

  it("refuses when the working copy has moved on from the checked commit, or has uncommitted changes", async () => {
    const moved = setup({});
    execFileSync("git", ["-C", moved.tree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "later"]);
    expect(await moved.build.run(moved.ctx)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/working copy is at .*not the checked commit/) });
    const dirty = setup({});
    execFileSync("sh", ["-c", `echo x > ${dirty.tree}/loose.txt`]);
    expect(await dirty.build.run(dirty.ctx)).toMatchObject({ outcome: "failed", note: expect.stringMatching(/changes that were not committed/) });
  });
});

describe.runIf(bwrapAvailable())("a deployed product inside the sandbox", () => {
  it("serves, writes its store in the one folder it is given, and cannot see the harness folder", async () => {
    const root = mkdtempSync(join(tmpdir(), "deploy-sandbox-"));
    const harness = join(root, "harness");
    const checkout = join(harness, "versions", "p", "v1");
    mkdirSync(join(harness, "products"), { recursive: true });
    writeFileSync(join(harness, ".env"), "SECRET=1\n");
    cpSync(new URL("../runtime/", import.meta.url), join(checkout, "runtime"), { recursive: true });
    mkdirSync(join(checkout, "src"), { recursive: true });
    const probe = `import { serveProduct } from "../runtime/index.ts";
import { existsSync } from "node:fs";
export const product = { async handle() { return { status: "handled", summary: "env visible: " + existsSync(${JSON.stringify(join(harness, ".env"))}) }; } };
`;
    writeFileSync(join(checkout, "src", "product.ts"), probe.replace('import { serveProduct } from "../runtime/index.ts";\n', ""));
    writeFileSync(join(checkout, "src", "main.ts"), readFileSync(new URL("./fixtures/example-product/src/main.ts", import.meta.url), "utf8").replace("../../../../runtime/index.ts", "../runtime/index.ts"));
    const services = new CheckServices({ model: async () => ({ text: "", tokensIn: 0, tokensOut: 0, costUsd: 0 }) });
    services.use("p", new CaseWorld([{ name: "helpdesk_get_ticket", inputSchema: { type: "object", properties: {} } }], {}));
    const address = await services.start();
    const desks = new DeskProcesses({
      command: ["unused"], productsDir: join(harness, "products"), log: () => undefined, services: () => address,
      built: () => ({ dir: checkout, sandbox: (dir, store) => bwrapArgs(dir, { hide: [harness], network: true, writable: [join(store, "..")] }) }),
    });
    try {
      const url = await desks.start("p", "v1");
      expect(await desks.health("p", "v1")).toBeNull();
      const answer = (await (await fetch(`${url}/deliver`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ product_id: "p", request_id: "r", kind: "ticket.created", virtual_now: "2026-12-14T09:00:00Z", payload: { ticket_id: "T" } }) })).json()) as { summary: string };
      expect(answer.summary).toBe("env visible: false");
      expect(existsSync(desks.productStorePath("p"))).toBe(true);
    } finally {
      await desks.stopAll();
      await services.close();
    }
  }, 30_000);
});
