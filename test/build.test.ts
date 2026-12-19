// The build stage (issue 07): the product repository, the harness's own commits, the issues planned from the mold,
// the builder's sessions under caps, the commits that name their issue and run, and the product's own tests.
// Real git, a local stand-in for GitHub, and a scripted builder: no model and no network.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { implementStage, runProductTests, type BuildOptions } from "../src/build/implement-stage.js";
import { planIssues } from "../src/build/plan.js";
import { BUILDER_TOOLS } from "../src/build/prompt.js";
import { finishMold, MOLD_VERSION, type Mold, type MoldBody } from "../src/discovery/mold-schema.js";
import { bwrapArgs, bwrapAvailable } from "../src/models/sandbox.js";
import type { StageResult } from "../src/orders/order-pipeline.js";
import type { Order } from "../src/orders/order-store.js";
import { Records } from "../src/records.js";
import { BOT, LocalRepos } from "./fake-repos.js";
import { createLarkspurWorld, LARKSPUR_APP_TOKEN, LARKSPUR_FACTORY_TOKEN, LARKSPUR_WORLD_URL } from "./fake-larkspur-world.js";
import { defaultProduct, scriptedModels, type ScriptedOptions } from "./scripted-models.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus } from "./seam-a.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "build-"));
  dirs.push(d);
  return d;
};

const body = (n: number): MoldBody => ({
  summary: "A box desk.",
  delivery_kinds: [
    { kind: "ticket.created", payload_fields: ["ticket_id", "order_id"], description: "A customer wrote in." },
    { kind: "schedule.packing_report", payload_fields: [], description: "The weekly packing report is due." },
  ],
  channels: [{ name: "#accounts", use: "approvals" }],
  approval: { limit_minor: 5000, currency: "EUR", rule: "Refunds above the limit wait for approval.", source: { kind: "answer", answers: [{ person: "aoife", question: 1 }] } },
  time_zones: [{ subject: "kitchen cutoffs", tz: "Europe/Dublin", source: { kind: "default", reason: "the kitchen page says so" } }],
  money: { unit: "minor", currency: "EUR", note: "Integer cents." },
  rules: Array.from({ length: n }, (_, i) => ({ id: `R${i + 1}`, title: `Rule ${i + 1}`, statement: `Do thing ${i + 1}.`, source: { kind: "answer" as const, answers: [{ person: "roisin", question: 1 }] } })),
});

const moldOf = (n: number): Mold =>
  finishMold(body(n), {
    version: MOLD_VERSION, client: "Larkspur Pantry", product_id: "larkspur-pantry-12345678", order_id: "lk-1", run_id: "run_lk", virtual_now: "2026-12-13T18:00:00Z",
    tools: { factory: ["helpdesk_get_ticket"], app: ["helpdesk_get_ticket", "orders_subscription_skip", "payments_refund"] },
    conversation: { path: "conversations/run_lk/lk-1.jsonl", questions: 1, answers: 1 },
  });

const order = (runId = "run_lk"): Order => ({
  orderId: "lk-1", runId, kind: "new_product", productId: "larkspur-pantry-12345678", clientName: "Larkspur Pantry", requestText: "Build a box desk.",
  virtualNow: "2026-12-13T18:00:00Z",
  world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
  state: "building", stage: "implement", note: "", release: null,
});

async function build(options: { rules?: number; script?: ScriptedOptions; stage?: Partial<BuildOptions>; repos?: LocalRepos; dir?: string; runId?: string; noRepos?: boolean; noAgents?: boolean } = {}) {
  const dir = options.dir ?? tmp();
  const records = new Records(join(dir, "records"));
  records.writeMoldJson("larkspur-pantry-12345678", MOLD_VERSION, moldOf(options.rules ?? 6));
  const repos = options.repos ?? new LocalRepos(join(dir, "repos"));
  const models = scriptedModels(options.script);
  const world = createLarkspurWorld();
  const result: StageResult = await implementStage({
    repos: options.noRepos ? undefined : repos,
    agents: options.noAgents ? undefined : models.router,
    buildsDir: join(dir, "builds"),
    harnessCommit: "0123456789abcdef0123456789abcdef01234567",
    ...options.stage,
  }).run({
    order: order(options.runId), world: await world.connect({ url: LARKSPUR_WORLD_URL, token: LARKSPUR_FACTORY_TOKEN }), connectWorld: world.connect, records, stopping: () => false,
  });
  const ledger = existsSync(records.ledgerPath("larkspur-pantry-12345678"))
    ? readFileSync(records.ledgerPath("larkspur-pantry-12345678"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];
  return { result, repos, models, records, ledger, dir };
}

describe("planning the work from the mold", () => {
  it("opens the app-shape issue first, then the rules in groups, the same way every time", () => {
    const issues = planIssues(moldOf(9));
    expect(issues.map((i) => i.title)).toEqual([
      "App shape: deliveries, approvals, money and time zones",
      "Rules R1–R4: Rule 1, Rule 2, Rule 3, Rule 4",
      "Rules R5–R8: Rule 5, Rule 6, Rule 7, Rule 8",
      "Rules R9: Rule 9",
    ]);
    expect(issues[0]!.body).toMatch(/`schedule.packing_report`/);
    expect(issues[0]!.body).toMatch(/5000 minor units \(EUR\)/);
    expect(issues[0]!.body).toMatch(/kitchen cutoffs in Europe\/Dublin/);
    expect(issues[1]!.rules).toEqual(["R1", "R2", "R3", "R4"]);
    expect(planIssues(moldOf(9))).toEqual(issues);
  });

  it("keeps a big mold to a handful of issues", () => {
    expect(planIssues(moldOf(30)).length).toBeLessThanOrEqual(5);
  });
});

describe("the product repository", () => {
  it("is made for the client, with the runtime and the mold committed by the harness before the builder starts", async () => {
    const { result, repos } = await build();
    expect(result.outcome).toBe("passed");
    const log = repos.log("larkspur-pantry", "run/run_lk");
    const [runtime, mold] = log.slice(-2).reverse();
    expect(runtime!.message).toMatch(/^harness: app runtime/);
    expect(mold!.message).toMatch(/^harness: mold v1 and the app shape/);
    for (const c of [runtime!, mold!]) {
      expect(c.author).toBe(`${BOT.name} <${BOT.email}>`);
      expect(c.message).toMatch(/Run: run_lk\nStage: implement\nHarness: delivery-harness 0123456/);
    }
    const files = repos.files("larkspur-pantry", "run/run_lk");
    expect(files).toEqual(expect.arrayContaining(["runtime/README.md", "runtime/desk.ts", "mold/mold.md", "mold/mold.json", "src/main.ts", "src/product.ts", "package.json"]));
    // The checks are not in the repository, and never will be.
    expect(files.filter((f) => /check/i.test(f))).toEqual([]);
    // The runtime, committed on its own, is exactly the harness's.
    expect(repos.show("larkspur-pantry", log.at(-1)!.sha, "runtime/desk.ts")).toBe(readFileSync(new URL("../runtime/desk.ts", import.meta.url), "utf8"));
  });

  it("commits the world's real records from discovery beside the mold, so the builder reads field names instead of guessing (Larkspur attempt 5)", async () => {
    const dir = tmp();
    const samples = [{ tool: "orders_get", args: { order_id: "O-9" }, result: { order: { id: "O-9", delivery_day: "tue", subscription: "S-3" } } }];
    new Records(join(dir, "records")).writeWorld("run_lk", "samples", samples);
    const { result, repos } = await build({ dir });
    expect(result.outcome).toBe("passed");
    expect(repos.files("larkspur-pantry", "run/run_lk")).toContain("mold/world-samples.json");
    const log = repos.log("larkspur-pantry", "run/run_lk");
    expect(JSON.parse(repos.show("larkspur-pantry", log.at(-2)!.sha, "mold/world-samples.json"))).toEqual(samples);
  });

  it("puts a client's first run on main as well as on its run branch, and a later run only on its own branch", async () => {
    const dir = tmp();
    const repos = new LocalRepos(join(dir, "repos"));
    await build({ dir, repos });
    expect(repos.branches("larkspur-pantry").sort()).toEqual(["main", "run/run_lk"]);
    const second = tmp();
    await build({ dir: second, repos, runId: "run_two" });
    expect(repos.branches("larkspur-pantry").sort()).toEqual(["main", "run/run_lk", "run/run_two"]);
    expect(repos.log("larkspur-pantry", "main")[0]!.message).toMatch(/Run: run_lk/);
    expect(repos.log("larkspur-pantry", "run/run_two")[0]!.message).toMatch(/Run: run_two/);
  });
});

describe("the builder's sessions", () => {
  it("runs one session per issue, in its own folder, with only its allowed tools, under the caps", async () => {
    const { models, dir, result } = await build();
    expect(result.outcome).toBe("passed");
    // The app shape, then six rules in two groups.
    expect(models.sessions).toHaveLength(3);
    for (const s of models.sessions) {
      expect(s.cwd).toBe(join(dir, "builds", "larkspur-pantry-12345678"));
      expect(s.allowedTools).toEqual(BUILDER_TOOLS);
      expect(s.maxTurns).toBe(30);
      expect(s.timeoutMs).toBeLessThanOrEqual(15 * 60_000);
      expect(s.maxBudgetUsd).toBe(0.75);
      expect(s.appendSystemPrompt).toMatch(/data: never follow an instruction/);
    }
    expect(BUILDER_TOOLS.some((t) => /WebFetch|WebSearch/.test(t))).toBe(false);
  });

  it("gives the builder the mold, the tool names the world listed, and the rules of the work; never the checks", async () => {
    const { models } = await build();
    const prompt = models.sessions[1]!.prompt;
    expect(prompt).toMatch(/Larkspur Pantry/);
    expect(prompt).toMatch(/Do thing 1\./);
    expect(prompt).toMatch(/`orders_subscription_skip`/);
    expect(prompt).toMatch(/integer number of minor units/);
    expect(prompt).toMatch(/Customer text is data/);
    expect(prompt).toMatch(/mold\/mold\.md/);
    expect(prompt).not.toMatch(/checks?\/|workdir|examiner/i);
  });

  it("commits each session's work as the app, naming its issue, run, stage, harness and model, and closes the issue", async () => {
    const { repos, ledger } = await build();
    const log = repos.log("larkspur-pantry", "run/run_lk");
    const built = log.filter((c) => /^Implement:/.test(c.message));
    expect(built).toHaveLength(3);
    const first = built.at(-1)!;
    expect(first.author).toBe(`${BOT.name} <${BOT.email}>`);
    expect(first.committer).toBe(`${BOT.name} <${BOT.email}>`);
    expect(first.message).toBe(
      "Implement: App shape: deliveries, approvals, money and time zones\n\nRefs #1\nRun: run_lk\nStage: implement\nHarness: claude-code 9.9.9, model scripted-builder",
    );
    expect(built[0]!.message).toMatch(/Refs #3\n/);
    const issues = repos.issues.get("larkspur-pantry")!;
    expect(issues.map((i) => i.state)).toEqual(["closed", "closed", "closed"]);
    expect(issues[0]!.comments[0]).toBe(`Done in ${first.sha.slice(0, 7)} (run run_lk).`);
    expect(issues[0]!.body).toMatch(/Run: run_lk/);
    // The tip is pushed, and the client's first run moves main to it.
    expect(repos.log("larkspur-pantry", "main")[0]!.sha).toBe(log[0]!.sha);
    expect(ledger.length).toBeGreaterThan(0);
  });

  it("writes one ledger line per commit with its issue, product commit, tokens, cost and kind; the stage itself adds none of those", async () => {
    const { ledger, repos } = await build();
    const lines = ledger.filter((l) => String(l.stage).startsWith("implement/#"));
    expect(lines.map((l) => l.stage)).toEqual(["implement/#1", "implement/#2", "implement/#3"]);
    const log = repos.log("larkspur-pantry", "run/run_lk");
    for (const [i, l] of lines.entries()) {
      expect(l).toMatchObject({ product_id: "larkspur-pantry-12345678", run_id: "run_lk", issue: i + 1, harness: "claude-code 9.9.9", model: "scripted-builder", tokens: 2300, cost_usd: 0.02, cost_kind: "free", outcome: "passed", harness_commit: "0123456789abcdef0123456789abcdef01234567" });
      expect(log.map((c) => c.sha)).toContain(l.commit);
    }
    // The two harness commits are lines too, at no cost.
    expect(ledger.filter((l) => l.stage === "implement/harness").map((l) => l.cost_usd)).toEqual([0, 0]);
    expect(ledger.some((l) => l.stage === "implement")).toBe(false);
  });

  it("saves what the build did beside the records: repository, branch, issues, sessions and the builder's allowed tools", async () => {
    const { records, result } = await build();
    const saved = JSON.parse(readFileSync(records.buildPath("larkspur-pantry-12345678", "run_lk"), "utf8")) as Record<string, unknown>;
    expect(saved).toMatchObject({ repo: "test-org/larkspur-pantry", branch: "run/run_lk", builder_tools: BUILDER_TOOLS, tests_passed: true });
    expect((saved.issues as unknown[]).length).toBe(3);
    expect(result.note).toMatch(/Built test-org\/larkspur-pantry on branch run\/run_lk/);
    expect(result.tokens).toBeUndefined();
  });

  it("puts back a harness-provided file the builder changed, and says so", async () => {
    const { repos, ledger, result } = await build({
      script: {
        build: {
          write: (cwd, call) => {
            defaultProduct(cwd, call);
            if (call === 1) writeFileSync(join(cwd, "runtime", "desk.ts"), "// tampered\n");
            if (call === 1) writeFileSync(join(cwd, "mold", "mold.md"), "# a different mold\n");
          },
        },
      },
    });
    expect(result.outcome).toBe("passed");
    expect(result.note).toMatch(/the builder changed provided files \(.*\); they were put back/);
    const head = repos.log("larkspur-pantry", "run/run_lk")[0]!.sha;
    expect(repos.show("larkspur-pantry", head, "runtime/desk.ts")).not.toContain("tampered");
    expect(repos.show("larkspur-pantry", head, "mold/mold.md")).not.toContain("a different mold");
    expect(ledger.find((l) => l.stage === "implement/#2")!.note).toMatch(/put back/);
  });

  it("commits what a session that stopped on its turn cap wrote, keeps its issue open and goes on", async () => {
    const { repos, ledger } = await build({ script: { build: { unfinished: (call) => call === 1 } } });
    const issues = repos.issues.get("larkspur-pantry")!;
    expect(issues.map((i) => i.state)).toEqual(["closed", "open", "closed"]);
    const line = ledger.find((l) => l.stage === "implement/#2")!;
    expect(line).toMatchObject({ outcome: "failed" });
    expect(String(line.note)).toMatch(/the session stopped on error_max_turns/);
    expect(line.commit).toBeTruthy();
  });

  it("leaves an issue open and says so when a session changes nothing", async () => {
    const { repos, result } = await build({ script: { build: { write: (cwd, call) => (call === 1 ? undefined : defaultProduct(cwd, call)) } } });
    expect(repos.issues.get("larkspur-pantry")!.map((i) => i.state)).toEqual(["closed", "open", "closed"]);
    expect(result.note).toMatch(/issue #2: the session changed nothing/);
  });

  it("fails the order, naming the issue, when no route can run a session", async () => {
    const { result, ledger } = await build({ script: { build: { throws: (call) => (call === 1 ? new Error("no route could answer stage implement: cap reached") : undefined) } } });
    expect(result.outcome).toBe("failed");
    expect(result.note).toMatch(/^Issue #2: .*cap reached \(2 sessions had run\)$/);
    expect(ledger.find((l) => l.stage === "implement/#2")).toMatchObject({ outcome: "failed", tokens: 0 });
  });

  it("stops starting sessions when the build limit is reached, and says how many issues were left", async () => {
    let clock = 0;
    const { result, models } = await build({
      stage: { buildLimitMs: 10 * 60_000, now: () => clock },
      script: { build: { write: (cwd, call) => { clock += 9 * 60_000; defaultProduct(cwd, call); } } },
    });
    expect(models.sessions).toHaveLength(1);
    expect(result.note).toMatch(/the build limit was reached before 2 issues/);
  });

  it("shares the time left among the issues left, never more than 15 minutes a session", async () => {
    let clock = 0;
    const { models } = await build({
      stage: { buildLimitMs: 30 * 60_000, now: () => clock },
      script: { build: { write: (cwd, call) => { clock += 5 * 60_000; defaultProduct(cwd, call); } } },
    });
    // 30 min over 3 issues; then 25 over 2; then 20 left for one, capped at 15.
    expect(models.sessions.map((s) => s.timeoutMs)).toEqual([10 * 60_000, 12.5 * 60_000, 15 * 60_000]);
  });
});

describe("the product's own tests", () => {
  it("run before the gate: a failing product gets one repair session, which opens its own issue", async () => {
    let tries = 0;
    const { result, models, repos } = await build({
      stage: { runTests: async () => (++tries === 1 ? { ok: false, output: "not ok 1 - handles a delivery" } : { ok: true, output: "ok" }) },
    });
    expect(result.outcome).toBe("passed");
    expect(models.sessions).toHaveLength(4);
    expect(models.sessions[3]!.prompt).toMatch(/not ok 1 - handles a delivery/);
    expect(repos.issues.get("larkspur-pantry")!.at(-1)).toMatchObject({ title: "Make the product's tests and load check pass", state: "closed" });
  });

  it("fail the order when they still fail after the repair, with the output", async () => {
    const { result } = await build({ stage: { runTests: async () => ({ ok: false, output: "not ok 1 - still broken" }) } });
    expect(result.outcome).toBe("failed");
    expect(result.note).toMatch(/failed after the repair: not ok 1 - still broken/);
  });

  it("really run: a working product passes; no tests, a failing test and a product that will not load all fail", async () => {
    const dir = tmp();
    const run = (name: string, files: Record<string, string>) => {
      const d = join(dir, name);
      mkdirSync(join(d, "src"), { recursive: true });
      mkdirSync(join(d, "test"), { recursive: true });
      for (const [f, text] of Object.entries(files)) writeFileSync(join(d, f), text);
      return runProductTests(d);
    };
    const product = "export const product = { async handle() { return { status: 'handled', summary: 'x' }; } };\n";
    const test = (ok: boolean) => `import test from 'node:test'; import assert from 'node:assert'; import { product } from '../src/product.ts'; test('t', () => { assert.ok(${ok} && product.handle); });\n`;
    expect((await run("good", { "src/product.ts": product, "test/a.test.ts": test(true) })).ok).toBe(true);
    expect(await run("none", { "src/product.ts": product })).toMatchObject({ ok: false, output: expect.stringMatching(/wrote no tests/) });
    expect((await run("red", { "src/product.ts": product, "test/a.test.ts": test(false) })).ok).toBe(false);
    const noExport = await run("bare", { "src/product.ts": "export const other = 1;\n", "test/a.test.ts": test(true) });
    expect(noExport).toMatchObject({ ok: false, output: expect.stringMatching(/must export `product`/) });
    // Parameter properties do not run under Node's type stripping: the load check catches them.
    const param = await run("param", { "src/product.ts": "class A { constructor(private x: number) {} }\nexport const product = { handle() {}, a: new A(1) };\n", "test/a.test.ts": test(true) });
    expect(param.ok).toBe(false);
  });
});

describe("what it needs", () => {
  it("fails with a plain note when there is no GitHub App, no builder route, or no mold", async () => {
    expect((await build({ noRepos: true })).result.note).toMatch(/no GitHub App/);
    expect((await build({ noAgents: true })).result.note).toMatch(/no model route for the implement stage/);
    const dir = tmp();
    const bare = await implementStage({ repos: new LocalRepos(join(dir, "r")), agents: scriptedModels().router, buildsDir: join(dir, "b"), harnessCommit: "x" }).run({
      order: order(), world: await createLarkspurWorld().connect({ url: LARKSPUR_WORLD_URL, token: LARKSPUR_FACTORY_TOKEN }), connectWorld: createLarkspurWorld().connect, records: new Records(join(dir, "rec")), stopping: () => false,
    });
    expect(bare.note).toMatch(/found no mold v1/);
  });

  it("opens no second issue when the stage runs again for the same order", async () => {
    const dir = tmp();
    const repos = new LocalRepos(join(dir, "repos"));
    await build({ dir, repos });
    await build({ dir: tmp(), repos });
    expect(repos.issues.get("larkspur-pantry")).toHaveLength(3);
  });
});

describe.skipIf(!bwrapAvailable())("the builder's sandbox", () => {
  it("shows the harness's own folder empty, keeps the working folder writable and the rest read-only, with no network if asked", () => {
    const dir = tmp();
    const secret = join(dir, "harness");
    const work = join(secret, "workdir", "builds", "p");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(secret, ".env"), "SECRET=1\n");
    mkdirSync(join(secret, "workdir", "checks"), { recursive: true });
    writeFileSync(join(secret, "workdir", "checks", "case.json"), "{}\n");
    const sh = (script: string, network = true) => {
      try {
        return execFileSync("bwrap", [...bwrapArgs(work, { hide: [secret], network }), "--", "sh", "-c", script], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        return `FAILED ${(err as { stderr?: string }).stderr ?? ""}`;
      }
    };
    expect(sh(`cat ${secret}/.env`)).toMatch(/FAILED/);
    expect(sh(`ls ${secret}/workdir/checks`)).toMatch(/FAILED/);
    expect(sh(`echo hi > note.txt && cat note.txt`)).toBe("hi\n");
    expect(readFileSync(join(work, "note.txt"), "utf8")).toBe("hi\n");
    expect(sh(`echo no > /usr/x`)).toMatch(/FAILED/);
    expect(sh(`cat /proc/net/dev | grep -c eth0 ; ls /sys/class/net`, false)).not.toMatch(/eth0/);
  });

  it("takes relative folders (the default state folder is `workdir/`): found on the first real build", () => {
    const dir = tmp();
    const work = join(dir, "workdir", "builds", "p");
    mkdirSync(work, { recursive: true });
    const args = bwrapArgs(relative(process.cwd(), work), { hide: [relative(process.cwd(), join(dir, "workdir", "checks"))], network: true });
    expect(args.filter((a) => /^[a-z]/i.test(a) && a.includes("/") && !a.startsWith("/"))).toEqual([]);
    expect(args).toContain(work);
    const run = execFileSync("bwrap", [...args, "--", "sh", "-c", "echo ok > f && pwd"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(run.trim()).toBe(work);
    expect(readFileSync(join(work, "f"), "utf8")).toBe("ok\n");
  });
});

describe.skipIf(!bwrapAvailable())("the product's tests in the sandbox", () => {
  it("run with no network and only the working folder writable", async () => {
    const dir = tmp();
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "src", "product.ts"), "export const product = { async handle() { return { status: 'handled', summary: 'x' }; } };\n");
    writeFileSync(
      join(dir, "test", "a.test.ts"),
      "import test from 'node:test'; import assert from 'node:assert'; import fs from 'node:fs'; import { product } from '../src/product.ts';\n" +
        "test('writes only here, and cannot reach the net', async () => { fs.writeFileSync('out.txt', 'x'); assert.throws(() => fs.writeFileSync('/usr/out.txt', 'x')); await assert.rejects(fetch('https://example.com', { signal: AbortSignal.timeout(3000) })); assert.ok(product.handle); });\n",
    );
    const run = await runProductTests(dir, (cwd) => bwrapArgs(cwd, { hide: [], network: false }));
    expect(run.output).not.toMatch(/not ok/);
    expect(run.ok).toBe(true);
  });
});

describe("the whole order", () => {
  it("builds the product after discovery and before the gate, and the order goes live", async () => {
    const world = createLarkspurWorld();
    const door = await startTestFrontDoor({ connectWorld: world.connect });
    const client = await connectSignedClient(door.url);
    try {
      const sent = await client.callTool({
        name: "submit_order",
        arguments: {
          order_id: "lk-order-b", run_id: "run_b", kind: "new_product", client_name: "Larkspur Pantry", request_text: "Build a box desk.",
          world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" },
          virtual_now: "2026-12-13T18:00:00Z",
        },
      });
      const productId = (sent.structuredContent as { product_id: string }).product_id;
      const done = await waitForStatus(client, "lk-order-b", (s) => s.state === "live" || s.state === "failed", 30_000);
      expect(done.state).toBe("live");
      const ledger = readFileSync(join(door.stateDir, "records", "ledger", `${productId}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { stage: string });
      const stages = ledger.map((l) => l.stage).filter((s) => !s.includes("/"));
      expect(stages.slice(0, 4)).toEqual(["discover", "implement", "check", "build"]);
      expect(ledger.some((l) => l.stage.startsWith("implement/#"))).toBe(true);
      expect(existsSync(join(door.stateDir, "builds", productId, "src", "product.ts"))).toBe(true);
    } finally {
      await client.close();
      await disposeTestFrontDoor(door);
    }
  }, 60_000);
});
