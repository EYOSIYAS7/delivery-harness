// Seam B: the reference desk's ticket decision under a governing policy.
// Expected values come from the brief's worked examples (E1–E10) and the policy text.
import { describe, expect, it } from "vitest";
import { decide } from "../../src/reference-desk/decide.js";
import { input, line, onDay, order, reading } from "./fixtures.js";

describe("brief examples", () => {
  it("E1: rain jacket $180, day 13, tags on → refund $172, no approval (R1, R5)", () => {
    const decision = decide(input());
    expect(decision).toMatchObject({
      action: "refund",
      amountCents: 17200,
      needsApproval: false,
      clauses: ["R1", "R5"],
      label: "fee_deducted",
    });
  });
});

describe("R10 approval limit", () => {
  it("E2: tent $420, day 16 → refund $412 waiting for approval (R1, R5, R10)", () => {
    const decision = decide(
      input({
        order: order({
          deliveredOn: "2026-11-28",
          lines: [line({ lineId: "L1", name: "Two-person tent", pricePaidCents: 42000 })],
        }),
        virtualNow: onDay("2026-11-28", 16),
      }),
    );
    expect(decision).toMatchObject({
      action: "refund",
      amountCents: 41200,
      needsApproval: true,
      clauses: ["R1", "R5", "R10"],
    });
  });

  it.each([
    { paid: 25800, amount: 25000, needsApproval: false },
    { paid: 25801, amount: 25001, needsApproval: true },
  ])("a refund of $amount cents needs approval: $needsApproval", ({ paid, amount, needsApproval }) => {
    const decision = decide(
      input({ order: order({ lines: [line({ lineId: "L1", name: "Pack", pricePaidCents: paid })] }) }),
    );
    expect(decision.amountCents).toBe(amount);
    expect(decision.needsApproval).toBe(needsApproval);
    expect(decision.clauses.includes("R10")).toBe(needsApproval);
  });
});

describe("R1 and R2 return windows (day 0 = delivery day)", () => {
  it("E3: boots $160, day 55, unworn → no refund; offer $152 store credit or an exchange (R2, R5)", () => {
    const decision = decide(
      input({
        order: order({
          deliveredOn: "2026-10-20",
          lines: [line({ lineId: "L1", name: "Hiking boots", pricePaidCents: 16000 })],
        }),
        virtualNow: onDay("2026-10-20", 55),
      }),
    );
    expect(decision).toMatchObject({
      action: "credit_or_exchange_offer",
      amountCents: 15200,
      needsApproval: false,
      clauses: ["R2", "R5"],
      ticketStatus: "waiting_on_customer",
    });
  });

  it.each([
    { day: 0, action: "refund", amountCents: 17200, clauses: ["R1", "R5"] },
    { day: 30, action: "refund", amountCents: 17200, clauses: ["R1", "R5"] },
    { day: 31, action: "credit_or_exchange_offer", amountCents: 17200, clauses: ["R2", "R5"] },
    { day: 60, action: "credit_or_exchange_offer", amountCents: 17200, clauses: ["R2", "R5"] },
    { day: 61, action: "decline", amountCents: null, clauses: ["R2"] },
  ])("day $day → $action", ({ day, action, amountCents, clauses }) => {
    const decision = decide(input({ virtualNow: onDay("2026-12-01", day) }));
    expect(decision).toMatchObject({ action, amountCents, clauses });
  });

  it("counts days on Halden Trail's calendar, not UTC's", () => {
    // 2026-12-02T03:00Z is still Dec 1 in US Eastern: day 30 after a Nov 1 delivery, not day 31.
    const decision = decide(input({ order: order({ deliveredOn: "2026-11-01" }), virtualNow: "2026-12-02T03:00:00Z" }));
    expect(decision.action).toBe("refund");
  });

  it("counts days on US Eastern time, where the shop runs, not US Mountain", () => {
    // 2026-12-02T05:30Z is 00:30 on Dec 2 in New York (day 31: too late for a refund) but still Dec 1 in Denver.
    const decision = decide(input({ order: order({ deliveredOn: "2026-11-01" }), virtualNow: "2026-12-02T05:30:00Z" }));
    expect(decision.action).not.toBe("refund");
  });

  it("a refund closes the ticket", () => {
    expect(decide(input()).ticketStatus).toBe("solved");
  });
});

describe("R11 hand to a person", () => {
  const handedOver = { action: "hand_to_person", amountCents: null, needsApproval: false, clauses: ["R11"], ticketStatus: "with_person" };

  it("E8: stove leaked fuel and burned the customer's hand → hand to a person, no refund decision", () => {
    const decision = decide(
      input({
        reading: reading({ defect: true, injuryOrSafety: true }),
        order: order({ lines: [line({ lineId: "L1", name: "Camp stove", pricePaidCents: 11000 })] }),
        virtualNow: onDay("2026-12-01", 20),
      }),
    );
    expect(decision).toMatchObject(handedOver);
  });

  it("E10: water bottle, day 8, customer has 4 returns in 90 days → hand to a person", () => {
    const decision = decide(input({ returnsInLast90Days: 4, virtualNow: onDay("2026-12-01", 8) }));
    expect(decision).toMatchObject(handedOver);
  });

  it("3 returns in 90 days is not more than 3: the ticket is decided as usual", () => {
    expect(decide(input({ returnsInLast90Days: 3 })).action).toBe("refund");
  });

  it("a legal threat → hand to a person", () => {
    expect(decide(input({ reading: reading({ legalThreat: true }) }))).toMatchObject(handedOver);
  });

  it("an open payment dispute → hand to a person", () => {
    expect(decide(input({ order: order({ openDispute: true }) }))).toMatchObject(handedOver);
  });

  it("a safety incident goes to a person even when the order cannot be identified", () => {
    const decision = decide(input({ reading: reading({ injuryOrSafety: true, orderNumber: null }), order: null }));
    expect(decision).toMatchObject(handedOver);
  });

  it("says why in the internal note", () => {
    expect(decide(input({ returnsInLast90Days: 4 })).note).toMatch(/4 returns in the last 90 days/);
  });
});

describe("R9 identification", () => {
  const asked = { action: "ask_customer", amountCents: null, needsApproval: false, clauses: ["R9"], label: null, ticketStatus: "waiting_on_customer" };

  it("E6: 'the stove I bought last month', no order number, email matches no order → ask, nothing else", () => {
    const decision = decide(input({ reading: reading({ orderNumber: null, email: "someone@else.com" }), order: null }));
    expect(decision).toMatchObject(asked);
  });

  it("an order number that does not match the order found → ask", () => {
    expect(decide(input({ reading: reading({ orderNumber: "HT-9999" }) }))).toMatchObject(asked);
  });

  it("an email matching the order identifies it without an order number", () => {
    const decision = decide(input({ reading: reading({ orderNumber: null, email: "Pat@Example.com" }) }));
    expect(decision.action).toBe("refund");
  });
});

describe("a reading the model is unsure of (ADR 0004)", () => {
  it("hands the ticket to a person instead of guessing", () => {
    const decision = decide(input({ reading: reading({ confident: false }) }));
    expect(decision).toMatchObject({ action: "hand_to_person", amountCents: null, ticketStatus: "with_person" });
  });

  it.each([
    { name: "unknown condition", r: { condition: "unknown" as const } },
    { name: "no items named on a two-line order", r: { items: [] } },
    { name: "an item not on the order", r: { items: [{ lineId: "L9" }] } },
  ])("hands over on $name", ({ r }) => {
    const twoLines = order({
      lines: [
        line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000 }),
        line({ lineId: "L2", name: "Beanie", pricePaidCents: 2500 }),
      ],
    });
    expect(decide(input({ reading: reading(r), order: twoLines })).action).toBe("hand_to_person");
  });

  it("takes the only line when a one-line order's item is not named", () => {
    expect(decide(input({ reading: reading({ items: [] }) })).amountCents).toBe(17200);
  });
});

describe("amounts: kit share (R12), missing parts (R7), cap (R6), label fee once (R5)", () => {
  const cookKit = line({
    lineId: "L1",
    name: "Cook kit",
    pricePaidCents: 12000,
    kitParts: [
      { partId: "pot", name: "Pot", listPriceCents: 8000 },
      { partId: "pan", name: "Pan", listPriceCents: 6000 },
    ],
  });

  it("E9: cook kit $120 (pot $80, pan $60 list), day 12, unused pan only → refund $43.43 (R12, R1, R5)", () => {
    // $120 × 60 ÷ 140 = $51.428… → $51.43, less the $8 label.
    const decision = decide(
      input({
        reading: reading({ items: [{ lineId: "L1", kitPartId: "pan" }] }),
        order: order({ lines: [cookKit] }),
        virtualNow: onDay("2026-12-01", 12),
      }),
    );
    expect(decision).toMatchObject({ action: "refund", amountCents: 4343, clauses: ["R12", "R1", "R5"] });
  });

  it("R7: an item returned without its parts loses 15% of its value", () => {
    // $180 − $27 = $153, less $8 = $145.
    const decision = decide(input({ reading: reading({ items: [{ lineId: "L1", missingParts: true }] }) }));
    expect(decision.amountCents).toBe(14500);
    expect(decision.clauses).toContain("R7");
  });

  it("R7 with R12: the 15% comes off the kit part's share, rounded half up", () => {
    // Pan share 5143; 15% = 771.45 → 771; 5143 − 771 = 4372; less 800 = 3572.
    const decision = decide(
      input({
        reading: reading({ items: [{ lineId: "L1", kitPartId: "pan", missingParts: true }] }),
        order: order({ lines: [cookKit] }),
      }),
    );
    expect(decision.amountCents).toBe(3572);
    expect(decision.clauses).toEqual(["R12", "R1", "R7", "R5"]);
  });

  it("R6: never more than was paid less what was already refunded on the line", () => {
    // $180 paid, $50 already refunded → at most $130, less $8.
    const decision = decide(
      input({ order: order({ lines: [line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000, refundedCents: 5000 })] }) }),
    );
    expect(decision.amountCents).toBe(12200);
    expect(decision.clauses).toContain("R6");
  });

  it("R6 applies after the R7 deduction", () => {
    // R7 gives $153; only $20 is left unrefunded, so the cap gives $20, less $8.
    const decision = decide(
      input({
        reading: reading({ items: [{ lineId: "L1", missingParts: true }] }),
        order: order({ lines: [line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000, refundedCents: 16000 })] }),
      }),
    );
    expect(decision.amountCents).toBe(1200);
    expect(decision.clauses).toEqual(["R1", "R7", "R6", "R5"]);
  });

  it("the internal note shows how the amount was reached", () => {
    expect(decide(input()).note).toBe("refund $172.00: items $180.00, less $8.00 label fee.");
    expect(
      decide(input({ order: order({ deliveredOn: "2026-11-28", lines: [line({ lineId: "L1", name: "Tent", pricePaidCents: 42000 })] }) })).note,
    ).toBe("refund $412.00: items $420.00, less $8.00 label fee. Above the $250.00 approval limit: waits for approval (R10).");
  });

  it("does not cite R6 when the cap does not bite", () => {
    expect(decide(input()).clauses).not.toContain("R6");
  });

  it("R5: the $8 label fee is deducted once per return, not per item", () => {
    const decision = decide(
      input({
        reading: reading({ items: [{ lineId: "L1" }, { lineId: "L2" }] }),
        order: order({
          lines: [
            line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000 }),
            line({ lineId: "L2", name: "Beanie", pricePaidCents: 2500 }),
          ],
        }),
      }),
    );
    expect(decision.amountCents).toBe(19700);
  });

  it("an item fully refunded already leaves nothing to return: declined under R6", () => {
    const decision = decide(
      input({ order: order({ lines: [line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000, refundedCents: 18000 })] }) }),
    );
    expect(decision).toMatchObject({ action: "decline", amountCents: null, clauses: ["R6"] });
  });
});

describe("R3 defects and R5 on Halden Trail's error", () => {
  const headlampOrder = order({
    deliveredOn: "2026-12-10",
    shippingFeeCents: 695,
    lines: [line({ lineId: "L1", name: "Headlamp", pricePaidCents: 4500 })],
  });
  const cracked = reading({ damagedOnArrival: true, condition: "used" });

  it("E4: headlamp $45 + $6.95 shipping arrived cracked → replacement with a free label; $51.95 if declined (R3, R5)", () => {
    const decision = decide(input({ reading: cracked, order: headlampOrder, virtualNow: "2026-12-11T16:00:00Z" }));
    expect(decision).toMatchObject({
      action: "replacement",
      amountCents: null,
      label: "free",
      clauses: ["R3", "R5"],
      fallback: { action: "refund", amountCents: 5195 },
    });
  });

  it.each(["out_of_stock", "declined"] as const)("E4 with the replacement %s → refund $51.95 in full", (outcome) => {
    const decision = decide(
      input({ reading: cracked, order: headlampOrder, virtualNow: "2026-12-11T16:00:00Z", replacementOutcome: outcome }),
    );
    expect(decision).toMatchObject({ action: "refund", amountCents: 5195, label: "free", clauses: ["R3", "R5"] });
  });

  it("a defect is covered worn or not, well past the return windows", () => {
    const decision = decide(input({ reading: reading({ defect: true, condition: "used" }), virtualNow: onDay("2026-12-01", 200) }));
    expect(decision.action).toBe("replacement");
  });

  it("a defect is covered up to one year from delivery, the anniversary included", () => {
    const defective = reading({ defect: true, condition: "used" });
    expect(decide(input({ reading: defective, virtualNow: "2027-12-01T16:00:00Z" })).action).toBe("replacement");
    expect(decide(input({ reading: defective, virtualNow: "2027-12-02T16:00:00Z" })).action).toBe("decline");
  });

  it("a defect is covered whatever the item's condition, even when the reader could not tell it", () => {
    expect(decide(input({ reading: reading({ defect: true, condition: "unknown" }) })).action).toBe("replacement");
  });

  it("a wrong item reported after the last return day is declined (R2)", () => {
    const decision = decide(input({ reading: reading({ wrongItem: true }), virtualNow: onDay("2026-12-01", 61) }));
    expect(decision).toMatchObject({ action: "decline", clauses: ["R2"] });
  });

  it("a wrong item is not held to final sale: we sent the wrong thing", () => {
    const gloves = order({ lines: [line({ lineId: "L1", name: "Gloves", pricePaidCents: 2000, finalSale: true })] });
    expect(decide(input({ order: gloves, reading: reading({ wrongItem: true }) })).action).toBe("replacement");
  });

  it("a defect is covered a full year from a Feb 29 delivery, and no longer", () => {
    const defective = reading({ defect: true });
    const leapOrder = order({ deliveredOn: "2028-02-29" });
    expect(decide(input({ reading: defective, order: leapOrder, virtualNow: "2029-02-28T16:00:00Z" })).action).toBe("replacement");
    expect(decide(input({ reading: defective, order: leapOrder, virtualNow: "2029-03-01T16:00:00Z" })).action).toBe("decline");
  });

  it("a wrong item gets a replacement and a free label (R5)", () => {
    const decision = decide(input({ reading: reading({ wrongItem: true }) }));
    expect(decision).toMatchObject({ action: "replacement", label: "free", fallback: { action: "refund", amountCents: 18000 } });
    expect(decision.clauses).toContain("R5");
  });
});

describe("R4 final sale", () => {
  const gloves = order({ lines: [line({ lineId: "L1", name: "Clearance gloves", pricePaidCents: 2000, finalSale: true })] });

  it("E5: clearance gloves $20, final sale, day 5, changed mind → decline politely, citing final sale (R4)", () => {
    const decision = decide(input({ order: gloves, virtualNow: onDay("2026-12-01", 5) }));
    expect(decision).toMatchObject({ action: "decline", amountCents: null, clauses: ["R4"], ticketStatus: "solved" });
  });

  it("a ticket mixing a final-sale line with a returnable one goes to a person", () => {
    const mixed = order({
      lines: [
        line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000 }),
        line({ lineId: "L2", name: "Clearance gloves", pricePaidCents: 2000, finalSale: true }),
      ],
    });
    const decision = decide(input({ order: mixed, reading: reading({ items: [{ lineId: "L1" }, { lineId: "L2" }] }) }));
    expect(decision.action).toBe("hand_to_person");
  });

  it("a defective final-sale item is still covered", () => {
    expect(decide(input({ order: gloves, reading: reading({ defect: true }) })).action).toBe("replacement");
  });
});

describe("R8 gifts", () => {
  const fleece = order({ gift: true, lines: [line({ lineId: "L1", name: "Fleece", pricePaidCents: 9000 })] });

  it("E7: fleece $90 bought as a gift, recipient asks for cash on day 10 → store credit of $82 (R8, R5)", () => {
    const decision = decide(input({ order: fleece, virtualNow: onDay("2026-12-01", 10) }));
    expect(decision).toMatchObject({ action: "credit", amountCents: 8200, clauses: ["R8", "R5"], ticketStatus: "solved" });
  });

  it("a defective gift falls back to store credit, never a refund", () => {
    const decision = decide(input({ order: fleece, reading: reading({ defect: true }), replacementOutcome: "out_of_stock" }));
    expect(decision).toMatchObject({ action: "credit", amountCents: 9000 });
    expect(decision.clauses).toEqual(["R3", "R8", "R5"]);
  });
});

describe("used items with no defect", () => {
  it("are not returnable: R1 and R2 need unused items", () => {
    const decision = decide(input({ reading: reading({ condition: "used" }), virtualNow: onDay("2026-12-01", 10) }));
    expect(decision).toMatchObject({ action: "decline", amountCents: null, clauses: ["R1"] });
  });

  it("are told it is because they were used, also on day 31–60", () => {
    const decision = decide(input({ reading: reading({ condition: "used" }), virtualNow: onDay("2026-12-01", 40) }));
    expect(decision.clauses).toEqual(["R2"]);
    expect(decision.reply).toMatch(/unused/);
    expect(decision.reply).not.toMatch(/past the last day/);
  });
});

describe("replies", () => {
  const cases = {
    "refund (E1)": input(),
    "refund awaiting approval (E2)": input({
      order: order({ deliveredOn: "2026-11-28", lines: [line({ lineId: "L1", name: "Two-person tent", pricePaidCents: 42000 })] }),
    }),
    "credit or exchange offer (E3)": input({ virtualNow: onDay("2026-12-01", 55) }),
    "replacement (E4)": input({ reading: reading({ damagedOnArrival: true }) }),
    "decline (E5)": input({ order: order({ lines: [line({ lineId: "L1", name: "Clearance gloves", pricePaidCents: 2000, finalSale: true })] }) }),
    "ask the customer (E6)": input({ reading: reading({ orderNumber: null }), order: null }),
    "credit (E7)": input({ order: order({ gift: true }) }),
    "hand to a person (E8)": input({ reading: reading({ injuryOrSafety: true }) }),
  };

  it.each(Object.entries(cases))("%s: short, names every clause, signed Halden Trail Support", (_name, caseInput) => {
    const decision = decide(caseInput);
    expect(decision.reply.trimEnd().endsWith("Halden Trail Support")).toBe(true);
    for (const clause of decision.clauses) expect(decision.reply).toContain(clause);
    expect(decision.reply.length).toBeLessThan(500);
  });

  it("states the amount to the cent and the item", () => {
    const { reply } = decide(input());
    expect(reply).toContain("$172.00");
    expect(reply).toContain("Rain jacket");
  });

  it("an offer does not say the label fee has been deducted: nothing has moved yet", () => {
    const { reply } = decide(input({ virtualNow: onDay("2026-12-01", 55) }));
    expect(reply).not.toMatch(/has been deducted/);
    expect(reply).toMatch(/\$8\.00 return label fee/);
  });

  it("an offer says what to reply with", () => {
    expect(decide(input({ virtualNow: onDay("2026-12-01", 55) })).reply).toMatch(/\$172\.00 in store credit or an exchange/);
  });

  it("asking the customer asks for the order number or the order's email", () => {
    expect(decide(cases["ask the customer (E6)"]).reply).toMatch(/order number.*email/i);
  });
});
