// Builders for Seam B: ticket readings, order facts and decision inputs with sensible defaults,
// so each test states only what its case is about.
import type { DecisionInput, OrderFacts, OrderLine, TicketReading } from "../../src/reference-desk/decide.js";
import { POLICY_V1 } from "../../src/reference-desk/policy.js";

export function line(overrides: Partial<OrderLine> & Pick<OrderLine, "lineId" | "name" | "pricePaidCents">): OrderLine {
  return { finalSale: false, refundedCents: 0, ...overrides };
}

export function order(overrides: Partial<OrderFacts> = {}): OrderFacts {
  return {
    orderId: "HT-1001",
    customerEmail: "pat@example.com",
    gift: false,
    deliveredOn: "2026-12-01",
    shippingFeeCents: 0,
    openDispute: false,
    lines: [line({ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000 })],
    ...overrides,
  };
}

export function reading(overrides: Partial<TicketReading> = {}): TicketReading {
  return {
    confident: true,
    wantedOutcome: "refund",
    items: [{ lineId: "L1" }],
    condition: "unused",
    defect: false,
    damagedOnArrival: false,
    wrongItem: false,
    injuryOrSafety: false,
    legalThreat: false,
    orderNumber: "HT-1001",
    email: null,
    ...overrides,
  };
}

export function input(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    reading: reading(),
    order: order(),
    returnsInLast90Days: 0,
    policy: POLICY_V1,
    virtualNow: "2026-12-14T16:00:00Z",
    ...overrides,
  };
}

/** `virtual_now` for a given day number after a delivery date (day 0 = delivery day), mid-morning US Eastern. */
export function onDay(deliveredOn: string, day: number): string {
  const d = new Date(`${deliveredOn}T16:00:00Z`);
  d.setUTCDate(d.getUTCDate() + day);
  return d.toISOString();
}
