// Seam B: policy is versioned data; a new policy needs no new decision code (ADR 0003).
import { describe, expect, it } from "vitest";
import { decide } from "../../src/reference-desk/decide.js";
import { governingPolicy, POLICY_V1, type Policy } from "../../src/reference-desk/policy.js";
import { input, line, onDay, order } from "./fixtures.js";

// Rosa's change order from the brief, written as policy data: 45 days for deliveries Nov 15–Dec 31,
// a 10% bonus on late-return store credit after the label fee, and a $150 approval limit.
const CHANGE_AT = "2026-12-15T18:00:00Z";
const HOLIDAY_V2: Policy = {
  ...POLICY_V1,
  version: "v2",
  effectiveFrom: CHANGE_AT,
  fullRefundWindowsByDelivery: [{ deliveredFrom: "2026-11-15", deliveredTo: "2026-12-31", days: 45 }],
  lateCreditBonusPercent: 10,
  approvalLimitCents: 15000,
};

describe("governing policy", () => {
  const policies = [HOLIDAY_V2, POLICY_V1];

  it("a ticket opened before the change follows v1", () => {
    expect(governingPolicy(policies, "2026-12-15T17:59:59Z").version).toBe("v1");
  });

  it("a ticket opened at or after the change follows v2", () => {
    expect(governingPolicy(policies, CHANGE_AT).version).toBe("v2");
    expect(governingPolicy(policies, "2026-12-16T09:00:00Z").version).toBe("v2");
  });

  it("refuses to guess when no policy was in force", () => {
    expect(() => governingPolicy([HOLIDAY_V2], "2026-12-01T00:00:00Z")).toThrow();
  });
});

describe("post-change examples under the holiday policy (v2 as data)", () => {
  it("post-change E1: the $172 refund now needs approval (R1, R5, R10)", () => {
    const decision = decide(input({ policy: HOLIDAY_V2, virtualNow: onDay("2026-12-01", 13) }));
    expect(decision).toMatchObject({ action: "refund", amountCents: 17200, needsApproval: true, clauses: ["R1", "R5", "R10"] });
  });

  it("post-change E3: boots delivered Oct 20, day 55 → offer $167.20 in store credit ($152 + 10%) or an exchange", () => {
    const decision = decide(
      input({
        policy: HOLIDAY_V2,
        order: order({ deliveredOn: "2026-10-20", lines: [line({ lineId: "L1", name: "Hiking boots", pricePaidCents: 16000 })] }),
        virtualNow: onDay("2026-10-20", 55),
      }),
    );
    expect(decision).toMatchObject({ action: "credit_or_exchange_offer", amountCents: 16720 });
  });

  it.each([
    { deliveredOn: "2026-12-01", day: 45, action: "refund" },
    { deliveredOn: "2026-12-01", day: 46, action: "credit_or_exchange_offer" },
    { deliveredOn: "2026-11-15", day: 45, action: "refund" },
    { deliveredOn: "2026-11-14", day: 31, action: "credit_or_exchange_offer" },
  ])("delivered $deliveredOn, day $day → $action", ({ deliveredOn, day, action }) => {
    const decision = decide(input({ policy: HOLIDAY_V2, order: order({ deliveredOn }), virtualNow: onDay(deliveredOn, day) }));
    expect(decision.action).toBe(action);
  });

  it("v1 gives no late-credit bonus: a $180 item on day 55 is offered $172 under v1", () => {
    const decision = decide(input({ order: order({ deliveredOn: "2026-10-20" }), virtualNow: onDay("2026-10-20", 55) }));
    expect(decision.amountCents).toBe(17200);
  });
});

describe("R10 limit under each policy", () => {
  it.each([
    { policy: POLICY_V1, paid: 25800, needsApproval: false },
    { policy: POLICY_V1, paid: 25801, needsApproval: true },
    { policy: HOLIDAY_V2, paid: 15800, needsApproval: false },
    { policy: HOLIDAY_V2, paid: 15801, needsApproval: true },
    { policy: HOLIDAY_V2, paid: 25800, needsApproval: true },
  ])("$policy.version: paid $paid cents (refund = paid − $8) needs approval: $needsApproval", ({ policy, paid, needsApproval }) => {
    const decision = decide(
      input({ policy, order: order({ lines: [line({ lineId: "L1", name: "Pack", pricePaidCents: paid })] }), virtualNow: onDay("2026-12-01", 5) }),
    );
    expect(decision.needsApproval).toBe(needsApproval);
  });
});

describe("purity", () => {
  it("the same input gives the same decision and the input is left as it was", () => {
    const caseInput = input();
    const before = structuredClone(caseInput);
    expect(decide(caseInput)).toEqual(decide(caseInput));
    expect(caseInput).toEqual(before);
  });
});
