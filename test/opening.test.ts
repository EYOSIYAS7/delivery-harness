// The opening reads the brief and the people out of `view` as Sim Hours really answers it (found on the first real run:
// the fakes answered a flat shape, so discovery found nobody to ask).
import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readView } from "../src/discovery/opening.js";

describe("readView", () => {
  it("reads the wrapped shape of a real run: personas and scenario.instruction_md", () => {
    const real = { ok: true, data: { run: { phase: { id: "order" } }, scenario: { id: "factory-contract-check", instruction_md: "**Contract check** ..." }, personas: [{ id: "sam", display_name: "Sam · Shop owner", role: "shop-owner", suggested_questions: [] }] } };
    expect(readView(real)).toEqual({ brief: "**Contract check** ...", people: real.data.personas });
  });

  it("reads a flat brief and people too, and gives an empty brief when there is none", () => {
    expect(readView({ brief: "b", people: [{ id: "a" }] })).toEqual({ brief: "b", people: [{ id: "a" }] });
    expect(readView(null)).toEqual({ brief: "", people: undefined });
    expect(readView({ ok: true, data: { scenario: { instruction_md: "  " } } }).brief).toBe("");
  });

  it("reads the views kept from the real runs in world/", () => {
    const path = "world/01a28a00-36d6-74d1-abdd-3ecc06037fc9/view.json";
    if (!existsSync(path)) return;
    const view = readView(JSON.parse(readFileSync(path, "utf8")));
    expect(view.brief).toMatch(/Contract check/);
    expect((view.people as Array<{ id: string }>).map((p) => p.id)).toEqual(["sam"]);
  });
});
