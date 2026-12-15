// Seam B: the desk's own decision tests (E1–E10, post-change E1 and E3), which the gate runs.
import { describe, expect, it } from "vitest";
import { checkDecisions, DECISION_EXAMPLES } from "../../src/reference-desk/decision-examples.js";

describe("the desk's decision tests", () => {
  it("cover E1–E10 and the post-change E1 and E3, and all pass", () => {
    const results = checkDecisions();
    expect(results.map((r) => r.name.split(" ").slice(0, r.name.startsWith("post-change") ? 2 : 1).join(" "))).toEqual([
      "E1", "E2", "E3", "E4", "E5", "E6", "E7", "E8", "E9", "E10", "post-change E1", "post-change E3",
    ]);
    expect(results.filter((r) => !r.passed)).toEqual([]);
  });

  it("report an example whose decision differs, saying how", () => {
    const e1 = DECISION_EXAMPLES[0]!;
    const [result] = checkDecisions([{ ...e1, expected: { ...e1.expected, amountCents: 17300 } }]);
    expect(result).toMatchObject({ passed: false });
    expect(result!.detail).toMatch(/amountCents: wanted 17300, got 17200/);
  });
});
