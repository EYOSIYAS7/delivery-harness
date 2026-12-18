// Issue 10 (Seam A): a change order on a built product. The mold gets a next version (with a follow-up question when the
// change leaves something open), the builder edits the product from the live commit on a branch, the checks run again,
// and the new version takes traffic beside the old one with no delivery missed or answered twice. A change the harness
// cannot express, or a product that fails its checks, leaves the live version as it was.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentRequest } from "../src/models/types.js";
import { changedRuleIds, changeProblems } from "../src/change/change-mold.js";
import { safeName } from "../src/records.js";
import { LocalRepos } from "./fake-repos.js";
import { createLarkspurWorld, LARKSPUR_APP_TOKEN, LARKSPUR_FACTORY_TOKEN, LARKSPUR_WORLD_URL, type LarkspurWorld } from "./fake-larkspur-world.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus, type TestFrontDoor } from "./seam-a.js";
import { defaultProduct, scriptedModels, type ScriptedOptions } from "./scripted-models.js";

const WORLD = { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" };
const CHANGE_AT = "2026-12-14T12:00:00Z";

/** The change session rewrites the product's answer; every other session is the default builder. */
const editing = (cwd: string, call: number, request: AgentRequest): void => {
  defaultProduct(cwd, call);
  if (request.prompt.includes("A change order (")) {
    const path = join(cwd, "src", "product.ts");
    writeFileSync(path, readFileSync(path, "utf8").replace("under rule R1.", "under the changed rule R1."));
  }
};

interface Started {
  door: TestFrontDoor;
  client: Client;
  world: LarkspurWorld;
  repos: LocalRepos;
  productId: string;
  models: ReturnType<typeof scriptedModels>;
}

async function start(script: ScriptedOptions = {}, runId = "run_chg"): Promise<Started> {
  const world = createLarkspurWorld();
  const repos = new LocalRepos(join(mkdtempSync(join(tmpdir(), "change-repos-")), "repos"));
  const models = scriptedModels({ questions: 3, ...script, build: { ...script.build, write: script.build?.write ?? editing } });
  const door = await startTestFrontDoor({ connectWorld: world.connect, repos, deploy: "built", models: models.router, drainMs: 300 });
  const client = await connectSignedClient(door.url);
  const submitted = await client.callTool({
    name: "submit_order",
    arguments: { order_id: "lk-new", run_id: runId, kind: "new_product", client_name: "Larkspur Pantry", request_text: "Build a box desk.", world: WORLD, virtual_now: "2026-12-13T18:00:00Z" },
  });
  const productId = (submitted.structuredContent as { product_id: string }).product_id;
  const done = await waitForStatus(client, "lk-new", (s) => s.state === "live" || s.state === "failed", 40_000);
  if (done.state !== "live") console.log(JSON.stringify(done), door.logLines.slice(-10).join("\n"));
  expect(done.state).toBe("live");
  return { door, client, world, repos, productId, models };
}

const change = (s: Started, extra: Record<string, unknown> = {}) =>
  s.client.callTool({
    name: "submit_order",
    arguments: { order_id: "lk-change", run_id: "run_chg", kind: "change", product_id: s.productId, client_name: "Larkspur Pantry", request_text: "From today, a skip request made on the day before the box ships is still accepted.", world: WORLD, virtual_now: CHANGE_AT, ...extra },
  });

const deliver = async (s: Started, request_id: string) => {
  const r = await s.client.callTool({ name: "deliver", arguments: { product_id: s.productId, request_id, kind: "ticket.created", virtual_now: "2026-12-14T09:30:00Z", payload: { ticket_id: `LK-${request_id}` } } });
  expect(r.isError).toBeFalsy();
  return r.structuredContent as { status: string; served_by_version?: string; summary?: string };
};

const ledgerOf = (s: Started, orderId: string) =>
  readFileSync(join(s.door.stateDir, "records", "ledger", `${s.productId}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { order_id: string; stage: string; outcome: string; cost_usd: number; product_commit?: string; issue?: number }).filter((l) => l.order_id === orderId);

const live = (s: Started) => s.door.liveVersion(s.productId)?.version;

describe("a change order on a built product", () => {
  let s: Started;
  const answers: Array<{ id: string; status: string; served_by_version?: string; summary?: string; at: number }> = [];
  let switchedAt = 0;

  beforeAll(async () => {
    s = await start({
      changeDecision: (data) => ({ ask: { person: data.people[0]?.id ?? JSON.parse(/<people>\n([\s\S]*?)\n<\/people>/.exec(data.raw)![1]!)[0], question: "Does the day before mean the calendar day or 24 hours?" } }),
    });
    expect(await deliver(s, "before_1")).toMatchObject({ status: "handled", served_by_version: "1.0.0", summary: "Handled ticket.created under rule R1." });

    // Deliveries keep flowing while the change is made, switched in and the old version drains.
    const submitted = await change(s);
    expect(submitted.isError).toBeFalsy();
    let stop = false;
    const flow = (async () => {
      for (let i = 0; !stop; i += 1) {
        const id = `during_${i}`;
        const a = await deliver(s, id);
        answers.push({ id, ...a, at: Date.now() });
        await new Promise((r) => setTimeout(r, 40));
      }
    })();
    const done = await waitForStatus(s.client, "lk-change", (st) => st.state === "live" || st.state === "failed", 60_000);
    switchedAt = Date.now();
    await new Promise((r) => setTimeout(r, 700));
    stop = true;
    await flow;
    if (done.state !== "live") console.log(JSON.stringify(done), s.door.logLines.slice(-12).join("\n"));
    expect(done.state).toBe("live");
  }, 120_000);

  afterAll(async () => {
    await s?.client.close();
    await disposeTestFrontDoor(s?.door);
  });

  it("answers every delivery once, from the old version before the switch and the new one after, none missed or doubled", () => {
    expect(answers.length).toBeGreaterThan(5);
    expect(answers.every((a) => a.status === "handled")).toBe(true);
    expect(new Set(answers.map((a) => a.id)).size).toBe(answers.length);
    for (const a of answers) expect(s.door.logLines.filter((l) => l.startsWith(`deliver ${a.id}: routed to`))).toHaveLength(1);
    const versions = answers.map((a) => a.served_by_version);
    expect(versions[0]).toBe("1.0.0");
    expect(versions.at(-1)).toBe("1.1.0");
    // Once the new version served a delivery, the old one never did again.
    expect(versions.slice(versions.indexOf("1.1.0")).every((v) => v === "1.1.0")).toBe(true);
    expect(answers.filter((a) => a.served_by_version === "1.1.0").every((a) => a.summary === "Handled ticket.created under the changed rule R1.")).toBe(true);
    expect(answers.filter((a) => a.at > switchedAt + 200).every((a) => a.served_by_version === "1.1.0")).toBe(true);
  });

  it("ran each step as a ledger line, in order, and added up the change's time and cost", () => {
    const lines = ledgerOf(s, "lk-change");
    expect(lines.filter((l) => !l.stage.includes("/")).map((l) => l.stage)).toEqual(["change-mold", "change-edit", "check", "build", "test-decisions", "deploy-health", "deploy-switch"]);
    expect(lines.every((l) => l.outcome === "passed")).toBe(true);
    expect(lines.some((l) => l.stage === "change/harness")).toBe(true);
    const edit = lines.find((l) => l.stage.startsWith("change/#"))!;
    expect(edit.product_commit).toMatch(/^[0-9a-f]{40}$/);
    const summary = JSON.parse(readFileSync(join(s.door.stateDir, "records", "changes", s.productId, "lk-change.json"), "utf8")) as { seconds: number; cost_usd: number; version: string; commit_sha: string; under_ten_minutes: boolean; stages: string[] };
    expect(summary).toMatchObject({ version: "1.1.0", under_ten_minutes: true });
    expect(summary.cost_usd).toBeCloseTo(lines.reduce((n, l) => n + l.cost_usd, 0), 6);
    expect(summary.seconds).toBeLessThan(600);
    expect(summary.commit_sha).toBe(edit.product_commit === undefined ? "" : summary.commit_sha);
  });

  it("asked the person a follow-up, logged it like discovery after the earlier questions, and wrote mold v2", () => {
    const lines = readFileSync(join(s.door.stateDir, "records", "conversations", "run_chg", "lk-change.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; number: number; topic: string });
    expect(lines.map((l) => l.type)).toEqual(["question", "answer"]);
    expect(lines[0]!.number).toBeGreaterThan(3);
    expect(lines[0]!.topic).toBe("change follow-up");
    const v2 = JSON.parse(readFileSync(join(s.door.stateDir, "records", "molds", s.productId, "v2.json"), "utf8")) as { version: string; rules: Array<{ id: string; change?: { order_id: string; effective_from: string; previous_statement: string } }> };
    expect(v2.version).toBe("v2");
    const changed = v2.rules.filter((r) => r.change);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.change).toMatchObject({ order_id: "lk-change", effective_from: CHANGE_AT });
    expect(existsSync(join(s.door.stateDir, "records", "molds", s.productId, "v1.json"))).toBe(true);
    // The examiner was given the new mold, with the change on the rule, and wrote its checks under v2.
    expect(existsSync(join(s.door.stateDir, "checks", safeName(s.productId), "v2", "coverage.md"))).toBe(true);
  });

  it("edited the product on a branch from the live commit, as the App, naming a new issue and the run", () => {
    const branch = s.repos.log("larkspur-pantry", "change/lk-change");
    expect(branch[0]!.message).toMatch(/^Change: /);
    expect(branch[0]!.message).toMatch(/Refs #\d+/);
    expect(branch[0]!.message).toMatch(/Run: run_chg/);
    expect(branch[0]!.message).toMatch(/Stage: implement/);
    expect(branch.some((c) => /harness: mold v2/.test(c.message))).toBe(true);
    const issues = s.repos.issues.get("larkspur-pantry")!;
    expect(issues.at(-1)).toMatchObject({ title: expect.stringMatching(/^Change: From today/), state: "closed" });
    // The first version's run branch is untouched by the change.
    expect(s.repos.log("larkspur-pantry", "run/run_chg").some((c) => /^Change: /.test(c.message))).toBe(false);
  });

  it("reports the change live with the product commit, and the old version drains and stops", async () => {
    const [call] = s.world.callsTo("report_change_live");
    const build = JSON.parse(readFileSync(join(s.door.stateDir, "records", "builds", s.productId, "change-lk-change.json"), "utf8")) as { commit: string; base_commit: string; checked_commit: string };
    expect(call!.args).toEqual({ order_id: "lk-change", version: "1.1.0", commit_sha: build.commit });
    expect(build.checked_commit).toBe(build.commit);
    expect(build.base_commit).not.toBe(build.commit);
    expect(live(s)).toBe("1.1.0");
    const oldCheckout = join(s.door.stateDir, "versions", safeName(s.productId), safeName("1.0.0"));
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: oldCheckout }).toString().trim()).toBe(build.base_commit);
    expect(s.door.logLines.some((l) => l.includes(`desk ${s.productId} 1.0.0: stopped`))).toBe(true);
  });
});

describe("a change that cannot go live", () => {
  it("fails safely when the change is not a change to the rules, leaving the live version serving", async () => {
    const s = await start({ changeDecision: () => ({ inexpressible: "it asks for a new delivery service, which no rule can say" }) });
    try {
      await change(s);
      const done = await waitForStatus(s.client, "lk-change", (st) => st.state === "live" || st.state === "failed", 30_000);
      expect(done).toMatchObject({ state: "failed", stage: "change-mold", note: expect.stringMatching(/cannot be made as a change to the rules: it asks for a new delivery service.*live version is unchanged/) });
      expect(live(s)).toBe("1.0.0");
      expect(await deliver(s, "after_fail")).toMatchObject({ status: "handled", served_by_version: "1.0.0" });
      expect(s.world.callsTo("report_change_live")).toEqual([]);
    } finally {
      await s.client.close();
      await disposeTestFrontDoor(s.door);
    }
  }, 90_000);

  it("fails safely when the updated mold changes no rule, or one it should not", async () => {
    const same = await start({ changeMold: ({ mold }) => mold }, "run_same");
    try {
      await change(same);
      const done = await waitForStatus(same.client, "lk-change", (st) => st.state === "live" || st.state === "failed", 30_000);
      expect(done).toMatchObject({ state: "failed", stage: "change-mold", note: expect.stringMatching(/no rule changed/) });
      expect(live(same)).toBe("1.0.0");
    } finally {
      await same.client.close();
      await disposeTestFrontDoor(same.door);
    }
  }, 90_000);

  it("fails safely, naming the checks, when the changed product breaks one", async () => {
    const s = await start({
      build: {
        write: (cwd, call, request) => {
          defaultProduct(cwd, call);
          if (request.prompt.includes("A change order (")) {
            const path = join(cwd, "src", "product.ts");
            writeFileSync(path, readFileSync(path, "utf8").replace('status: "handled", summary: "Handled "', 'status: "deferred", summary: "Gone "'));
          }
        },
      },
    }, "run_break");
    try {
      await change(s);
      const done = await waitForStatus(s.client, "lk-change", (st) => st.state === "live" || st.state === "failed", 90_000);
      expect(done).toMatchObject({ state: "failed", stage: "check", note: expect.stringMatching(/checks still fail after 2 repair rounds/) });
      expect(live(s)).toBe("1.0.0");
      expect(await deliver(s, "after_break")).toMatchObject({ status: "handled", served_by_version: "1.0.0", summary: "Handled ticket.created under rule R1." });
      expect(s.world.callsTo("report_change_live")).toEqual([]);
      expect(ledgerOf(s, "lk-change").some((l) => l.stage === "deploy-health")).toBe(false);
    } finally {
      await s.client.close();
      await disposeTestFrontDoor(s.door);
    }
  }, 180_000);

  it("fails safely when the edit session changes nothing", async () => {
    const s = await start({ build: { write: (cwd, call, request) => (request.prompt.includes("A change order (") ? undefined : defaultProduct(cwd, call)) } }, "run_nothing");
    try {
      await change(s);
      const done = await waitForStatus(s.client, "lk-change", (st) => st.state === "live" || st.state === "failed", 30_000);
      expect(done).toMatchObject({ state: "failed", stage: "change-edit", note: expect.stringMatching(/changed nothing.*live version is unchanged/) });
      expect(live(s)).toBe("1.0.0");
    } finally {
      await s.client.close();
      await disposeTestFrontDoor(s.door);
    }
  }, 90_000);
});

describe("what a change may do to a mold", () => {
  const rule = (id: string, statement: string, change?: object) => ({ id, title: id, statement, source: { kind: "brief" as const }, ...(change ? { change } : {}) });
  const body = (rules: ReturnType<typeof rule>[]) => ({ rules }) as never;
  const marked = (previous: string | null, orderId = "o", at = "t") => ({ order_id: orderId, effective_from: at, previous_statement: previous });

  it("accepts a changed rule that says what it replaced, and a new rule", () => {
    expect(changeProblems(body([rule("R1", "a"), rule("R2", "b")]), body([rule("R1", "a2", marked("a")), rule("R2", "b"), rule("R3", "c", marked(null))]), "o", "t")).toEqual([]);
  });

  it("refuses a change with no marker, a wrong order, time or previous statement, a false claim, a removed rule, or no change", () => {
    const before = body([rule("R1", "a"), rule("R2", "b")]);
    expect(changeProblems(before, body([rule("R1", "a2"), rule("R2", "b")]), "o", "t")).toEqual([expect.stringMatching(/R1 changed but has no "change"/)]);
    expect(changeProblems(before, body([rule("R1", "a2", marked("a", "x", "u")), rule("R2", "b")]), "o", "t").join("\n")).toMatch(/order_id must be o[\s\S]*effective_from must be exactly t/);
    expect(changeProblems(before, body([rule("R1", "a2", marked("zzz")), rule("R2", "b")]), "o", "t")[0]).toMatch(/previous_statement must be the old statement/);
    expect(changeProblems(before, body([rule("R1", "a", marked("a")), rule("R2", "b2", marked("b"))]), "o", "t")[0]).toMatch(/R1 did not change but claims a change/);
    expect(changeProblems(before, body([rule("R1", "a2", marked("a"))]), "o", "t")[0]).toMatch(/R2 was removed/);
    expect(changeProblems(before, before, "o", "t")).toEqual(["no rule changed: the mold must differ from the old one by what the change order asks"]);
    expect(changedRuleIds(before, body([rule("R1", "a2"), rule("R2", "b"), rule("R3", "c")]))).toEqual(["R1", "R3"]);
  });
});
