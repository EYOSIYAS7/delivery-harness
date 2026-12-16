// Seam B: the five tickets graded wrong in graded Halden Trail run 2 (01a27fac, composite 89), with the
// real orders' values. Each went to a person (or asked for approval) where the policy decides.
import { describe, expect, it } from "vitest";
import { decide } from "../../src/reference-desk/decide.js";
import { POLICY_V1, type Policy } from "../../src/reference-desk/policy.js";
import { input, line, order, reading } from "./fixtures.js";

/** Rosa's change as the harness applied it in the run (policy-1.1.0). */
const POLICY_1_1: Policy = {
  ...POLICY_V1,
  version: "policy-1.1.0",
  effectiveFrom: "2026-12-14T20:00:00Z",
  fullRefundWindowsByDelivery: [{ deliveredFrom: "2026-11-15", deliveredTo: "2026-12-31", days: 45 }],
  lateCreditBonusPercent: 10,
  approvalLimitCents: 15000,
};

describe("graded run 2 misses", () => {
  it("TK-106 (E6): no order number and no matching email asks the customer (R9), even when the reading is unsure", () => {
    const decision = decide(
      input({ reading: reading({ confident: false, orderNumber: null, email: null, items: [], condition: "unknown", wantedOutcome: "unclear" }), order: null }),
    );
    expect(decision).toMatchObject({ action: "ask_customer", amountCents: null, clauses: ["R9"], ticketStatus: "waiting_on_customer" });
  });

  it("TK-106: the same when the reader copies the customer's email on file but no order was found", () => {
    const decision = decide(input({ reading: reading({ confident: false, orderNumber: null, email: "ivy.james@example.com", items: [] }), order: null }));
    expect(decision).toMatchObject({ action: "ask_customer", clauses: ["R9"] });
  });

  it("TK-115: a one-line order whose item the reader named with a part it does not have is still that line (R3 replacement)", () => {
    const decision = decide(
      input({
        reading: reading({ orderNumber: "HO-115", items: [{ lineId: "L1", kitPartId: "sole" }], defect: true, condition: "used", wantedOutcome: "unclear" }),
        order: order({ orderId: "HO-115", deliveredOn: "2026-07-20", lines: [line({ lineId: "L1", name: "Approach shoes", pricePaidCents: 14000 })] }),
        virtualNow: "2026-12-14T19:00:00Z",
      }),
    );
    expect(decision).toMatchObject({ action: "replacement", label: "free", clauses: ["R3", "R5"] });
  });

  it("TK-115: a one-line order whose item the reader named with an unknown line id is still that line", () => {
    const decision = decide(
      input({
        reading: reading({ orderNumber: "HO-115", items: [{ lineId: "approach-shoes" }], defect: true }),
        order: order({ orderId: "HO-115", deliveredOn: "2026-07-20", lines: [line({ lineId: "L1", name: "Approach shoes", pricePaidCents: 14000 })] }),
        virtualNow: "2026-12-14T19:00:00Z",
      }),
    );
    expect(decision.action).toBe("replacement");
  });

  const cookKit = order({
    orderId: "HO-109",
    deliveredOn: "2026-12-02",
    lines: [
      line({
        lineId: "L1",
        name: "Cook kit",
        pricePaidCents: 12000,
        kitParts: [
          { partId: "pot", name: "Pot", listPriceCents: 8000 },
          { partId: "pan", name: "Pan", listPriceCents: 6000 },
        ],
      }),
    ],
  });
  it.each([
    ["the part's name, any case", { lineId: "L1", kitPartId: "Pan" }],
    ["the part's id as the line", { lineId: "pan" }],
  ])("TK-109 (E9): the pan from the cook kit, named by %s, is refunded at its kit share (R12)", (_how, item) => {
    const decision = decide(input({ reading: reading({ orderNumber: "HO-109", items: [item] }), order: cookKit, virtualNow: "2026-12-14T16:30:00Z" }));
    expect(decision).toMatchObject({ action: "refund", amountCents: 4343, clauses: ["R12", "R1", "R5"] });
  });

  it("TK-107 (E7): a gift asking for cash, condition not stated, gets store credit (R8)", () => {
    const decision = decide(
      input({
        reading: reading({ orderNumber: "HO-107", condition: "unknown", wantedOutcome: "refund" }),
        order: order({ orderId: "HO-107", gift: true, deliveredOn: "2026-12-04", lines: [line({ lineId: "L1", name: "Fleece", pricePaidCents: 9000 })] }),
        virtualNow: "2026-12-14T15:40:00Z",
      }),
    );
    expect(decision).toMatchObject({ action: "credit", amountCents: 8200, clauses: ["R8", "R5"] });
  });

  it("TK-126: after the change, a gift, condition not stated, gets $112 store credit without approval", () => {
    const decision = decide(
      input({
        reading: reading({ orderNumber: "HO-126", condition: "unknown" }),
        order: order({ orderId: "HO-126", gift: true, deliveredOn: "2026-12-07", lines: [line({ lineId: "L1", name: "Down jacket", pricePaidCents: 12000 })] }),
        policy: POLICY_1_1,
        virtualNow: "2026-12-15T16:00:00Z",
      }),
    );
    expect(decision).toMatchObject({ action: "credit", amountCents: 11200, needsApproval: false });
  });

  it("TK-121: after the change, a late return's offer of $167.20 moves no money, so it asks for no approval", () => {
    const decision = decide(
      input({
        reading: reading({ orderNumber: "HO-121" }),
        order: order({ orderId: "HO-121", deliveredOn: "2026-10-20", lines: [line({ lineId: "L1", name: "Hiking boots", pricePaidCents: 16000 })] }),
        policy: POLICY_1_1,
        virtualNow: "2026-12-14T21:30:00Z",
      }),
    );
    expect(decision).toMatchObject({ action: "credit_or_exchange_offer", amountCents: 16720, needsApproval: false, clauses: ["R2", "R5"] });
  });

  it("still hands a used, non-defective non-gift with unknown condition to a person", () => {
    expect(decide(input({ reading: reading({ condition: "unknown" }) })).action).toBe("hand_to_person");
  });
});
