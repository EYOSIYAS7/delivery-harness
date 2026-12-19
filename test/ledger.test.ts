// Issue 01: every ledger line carries the figures RESULTS.md adds up, and old lines are migrated, not rewritten by hand.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { migrateLine } from "../scripts/migrate-ledger.ts";
import { completeLedgerLine } from "../src/records.js";
import { createLarkspurWorld, LARKSPUR_APP_TOKEN, LARKSPUR_FACTORY_TOKEN, LARKSPUR_WORLD_URL } from "./fake-larkspur-world.js";
import { connectSignedClient, disposeTestFrontDoor, startTestFrontDoor, waitForStatus } from "./seam-a.js";

/** The settled shape (issue 01): every field present, null where nothing was recorded. */
const ledgerLine = z.strictObject({
  product_id: z.string().min(1),
  order_id: z.string().min(1),
  run_id: z.string().nullable(),
  stage: z.string().min(1),
  harness: z.string().min(1),
  model: z.string().min(1),
  route: z.string().nullable(),
  tokens: z.number().nonnegative(),
  tokens_in: z.number().nonnegative().nullable(),
  tokens_out: z.number().nonnegative().nullable(),
  cost_usd: z.number().nonnegative(),
  // One kind, or several joined by "+" when a stage's calls fell back across accounts (Larkspur attempt 5's v2 check:
  // "billed+api_equivalent"); RESULTS.md counts such a line under billed and says so.
  cost_kind: z.string().regex(/^(billed|api_equivalent|free)(\+(billed|api_equivalent|free))*$/).nullable(),
  started_at: z.iso.datetime(),
  finished_at: z.iso.datetime(),
  duration_ms: z.number().nonnegative(),
  outcome: z.enum(["passed", "failed"]),
  commit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  harness_commit: z.string().min(7),
  issue: z.number().int().positive().nullable(),
  note: z.string(),
});

describe("migrating old ledger lines", () => {
  const old = { product_id: "p", order_id: "o", stage: "discover", harness: "delivery-harness", model: "none", tokens: 0, cost_usd: 0, started_at: "2026-12-16T13:51:45.551Z", finished_at: "2026-12-16T13:53:00.025Z", duration_ms: 74474, outcome: "passed", commit: "a42c897525c932729f343bcfe4c7a05a2b5f9cb2", note: "n" };

  it("moves the harness commit to harness_commit and leaves what was never recorded null", () => {
    const line = migrateLine(old);
    expect(line).toMatchObject({ commit: null, harness_commit: old.commit, run_id: null, route: null, tokens_in: null, tokens_out: null, cost_kind: null, issue: null, tokens: 0, note: "n" });
    expect(() => ledgerLine.parse(line)).not.toThrow();
  });

  it("makes the product commit of a build line the line's commit", () => {
    const sha = "1".repeat(40);
    expect(migrateLine({ ...old, stage: "implement/#1", product_commit: sha, issue: 3 })).toMatchObject({ commit: sha, harness_commit: old.commit, issue: 3 });
    expect(migrateLine({ ...old, product_commit: sha })).not.toHaveProperty("product_commit");
  });

  it("changes nothing in a line already migrated", () => {
    const once = migrateLine(old);
    expect(migrateLine(once)).toEqual(once);
    expect(Object.keys(once)).toEqual(Object.keys(completeLedgerLine({ ...old, harness_commit: old.commit } as never)));
  });
});

describe("the ledger in this repository", () => {
  it("parses every line of every ledger file", () => {
    const files = readdirSync("ledger").filter((f) => f.endsWith(".jsonl"));
    expect(files.length).toBeGreaterThan(0);
    let lines = 0;
    for (const f of files) {
      for (const l of readFileSync(join("ledger", f), "utf8").split("\n").filter(Boolean)) {
        const parsed = ledgerLine.safeParse(JSON.parse(l));
        expect(parsed.success, `${f}: ${parsed.success ? "" : parsed.error.message}`).toBe(true);
        lines += 1;
      }
    }
    expect(lines).toBeGreaterThan(50);
  });
});

describe("lines written by a real order", () => {
  it("carry the run, the route, the token split, the cost kind and the product commit of each stage", async () => {
    const world = createLarkspurWorld();
    const door = await startTestFrontDoor({ connectWorld: world.connect });
    const client = await connectSignedClient(door.url);
    try {
      const sent = await client.callTool({
        name: "submit_order",
        arguments: { order_id: "lk-ledger", run_id: "run_ledger", kind: "new_product", client_name: "Larkspur Pantry", request_text: "Build a box desk.", world: { mcp_url: LARKSPUR_WORLD_URL, factory_token: LARKSPUR_FACTORY_TOKEN, app_token: LARKSPUR_APP_TOKEN, expires_at: "2026-12-20T00:00:00Z" }, virtual_now: "2026-12-13T18:00:00Z" },
      });
      const productId = (sent.structuredContent as { product_id: string }).product_id;
      expect((await waitForStatus(client, "lk-ledger", (s) => s.state === "live" || s.state === "failed", 40_000)).state).toBe("live");
      const lines = readFileSync(join(door.stateDir, "records", "ledger", `${productId}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => ledgerLine.parse(JSON.parse(l)));
      expect(lines.every((l) => l.run_id === "run_ledger" && l.harness_commit === "0123456789abcdef0123456789abcdef01234567")).toBe(true);
      const discover = lines.find((l) => l.stage === "discover")!;
      expect(discover).toMatchObject({ route: "scripted/discovery", model: "scripted-model", cost_kind: "free", commit: null });
      expect(discover.tokens_in! + discover.tokens_out!).toBe(discover.tokens);
      expect(discover.tokens_in).toBeGreaterThan(0);
      const commits = lines.filter((l) => l.stage.startsWith("implement/#"));
      expect(commits.length).toBeGreaterThan(0);
      for (const c of commits) expect(c).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/), issue: expect.any(Number), route: "scripted/claude-code", cost_kind: "free" });
      // The stage's own line makes no commit and adds no cost: nothing is counted twice.
      expect(lines.find((l) => l.stage === "implement")).toMatchObject({ commit: null, cost_usd: 0, tokens: 0 });
    } finally {
      await client.close();
      await disposeTestFrontDoor(door);
    }
  }, 60_000);
});
