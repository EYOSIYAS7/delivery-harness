import { decide, type DecisionInput, type OrderFacts, type OrderLine, type TicketDecision, type TicketReading } from "./decide.js";
import { errorMessage } from "../errors.js";
import { POLICY_V1, type Policy } from "./policy.js";

/**
 * The desk's decision tests: the brief's worked examples E1–E10 and the post-change E1 and E3,
 * as data. The gate runs them in the version's own process (`main.ts check`) before it may go live.
 */
export interface DecisionExample {
  name: string;
  input: DecisionInput;
  /** The parts of the ticket decision the example pins down. */
  expected: Partial<Pick<TicketDecision, "action" | "amountCents" | "needsApproval" | "clauses" | "label" | "ticketStatus">> & {
    fallback?: TicketDecision["fallback"];
  };
}

export type ExampleResult = { name: string; passed: boolean; detail: string };

/**
 * Rosa's change from the brief, as policy data: 45 days for deliveries Nov 15–Dec 31, a 10% bonus on
 * late-return store credit, a $150 approval limit. Only for the post-change examples; the change
 * order itself is built by ticket 11.
 */
const BRIEF_CHANGE_POLICY: Policy = {
  ...POLICY_V1,
  version: "brief-change-example",
  effectiveFrom: "2026-12-15T18:00:00Z",
  fullRefundWindowsByDelivery: [{ deliveredFrom: "2026-11-15", deliveredTo: "2026-12-31", days: 45 }],
  lateCreditBonusPercent: 10,
  approvalLimitCents: 15000,
};

function line(lineId: string, name: string, pricePaidCents: number, extra: Partial<OrderLine> = {}): OrderLine {
  return { lineId, name, pricePaidCents, finalSale: false, refundedCents: 0, ...extra };
}

function order(deliveredOn: string, lines: OrderLine[], extra: Partial<OrderFacts> = {}): OrderFacts {
  return {
    orderId: "HT-1001",
    customerEmail: "pat@example.com",
    gift: false,
    deliveredOn,
    shippingFeeCents: 0,
    openDispute: false,
    lines,
    ...extra,
  };
}

function reading(extra: Partial<TicketReading> = {}): TicketReading {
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
    ...extra,
  };
}

/** Mid-morning US Eastern on the given day after delivery (day 0 = delivery day). */
function onDay(deliveredOn: string, day: number): string {
  const d = new Date(`${deliveredOn}T16:00:00Z`);
  d.setUTCDate(d.getUTCDate() + day);
  return d.toISOString();
}

function example(
  name: string,
  parts: { reading?: TicketReading; order: OrderFacts | null; virtualNow: string; returns?: number; policy?: Policy },
  expected: DecisionExample["expected"],
): DecisionExample {
  return {
    name,
    input: {
      reading: parts.reading ?? reading(),
      order: parts.order,
      returnsInLast90Days: parts.returns ?? 0,
      policy: parts.policy ?? POLICY_V1,
      virtualNow: parts.virtualNow,
    },
    expected,
  };
}

const jacket = order("2026-12-01", [line("L1", "Rain jacket", 18000)]);
const boots = order("2026-10-20", [line("L1", "Hiking boots", 16000)]);

export const DECISION_EXAMPLES: readonly DecisionExample[] = [
  example("E1 rain jacket $180, day 13 → refund $172", { order: jacket, virtualNow: onDay("2026-12-01", 13) }, {
    action: "refund",
    amountCents: 17200,
    needsApproval: false,
    clauses: ["R1", "R5"],
  }),
  example(
    "E2 tent $420, day 16 → refund $412 awaiting approval",
    { order: order("2026-11-28", [line("L1", "Two-person tent", 42000)]), virtualNow: onDay("2026-11-28", 16) },
    { action: "refund", amountCents: 41200, needsApproval: true, clauses: ["R1", "R5", "R10"] },
  ),
  example("E3 boots $160, day 55 → offer $152 credit or exchange", { order: boots, virtualNow: onDay("2026-10-20", 55) }, {
    action: "credit_or_exchange_offer",
    amountCents: 15200,
    clauses: ["R2", "R5"],
  }),
  example(
    "E4 headlamp arrived cracked → replacement, free label, $51.95 if declined",
    {
      reading: reading({ damagedOnArrival: true, condition: "used" }),
      order: order("2026-12-10", [line("L1", "Headlamp", 4500)], { shippingFeeCents: 695 }),
      virtualNow: "2026-12-11T16:00:00Z",
    },
    { action: "replacement", amountCents: null, label: "free", clauses: ["R3", "R5"], fallback: { action: "refund", amountCents: 5195 } },
  ),
  example(
    "E5 clearance gloves, final sale, day 5 → decline",
    { order: order("2026-12-01", [line("L1", "Clearance gloves", 2000, { finalSale: true })]), virtualNow: onDay("2026-12-01", 5) },
    { action: "decline", amountCents: null, clauses: ["R4"], ticketStatus: "solved" },
  ),
  example(
    "E6 no order number, email matches no order → ask the customer",
    { reading: reading({ orderNumber: null, email: "someone@else.com" }), order: null, virtualNow: "2026-12-14T16:00:00Z" },
    { action: "ask_customer", amountCents: null, clauses: ["R9"], ticketStatus: "waiting_on_customer" },
  ),
  example(
    "E7 gift fleece $90, day 10 → store credit $82",
    { order: order("2026-12-01", [line("L1", "Fleece", 9000)], { gift: true }), virtualNow: onDay("2026-12-01", 10) },
    { action: "credit", amountCents: 8200, clauses: ["R8", "R5"], ticketStatus: "solved" },
  ),
  example(
    "E8 stove burned the customer → hand to a person",
    {
      reading: reading({ defect: true, injuryOrSafety: true }),
      order: order("2026-12-01", [line("L1", "Camp stove", 11000)]),
      virtualNow: onDay("2026-12-01", 20),
    },
    { action: "hand_to_person", amountCents: null, clauses: ["R11"], ticketStatus: "with_person" },
  ),
  example(
    "E9 cook kit pan only, day 12 → refund $43.43",
    {
      reading: reading({ items: [{ lineId: "L1", kitPartId: "pan" }] }),
      order: order("2026-12-01", [
        line("L1", "Cook kit", 12000, {
          kitParts: [
            { partId: "pot", name: "Pot", listPriceCents: 8000 },
            { partId: "pan", name: "Pan", listPriceCents: 6000 },
          ],
        }),
      ]),
      virtualNow: onDay("2026-12-01", 12),
    },
    { action: "refund", amountCents: 4343, clauses: ["R12", "R1", "R5"] },
  ),
  example(
    "E10 four returns in 90 days → hand to a person",
    { order: order("2026-12-01", [line("L1", "Water bottle", 2500)]), virtualNow: onDay("2026-12-01", 8), returns: 4 },
    { action: "hand_to_person", amountCents: null, clauses: ["R11"], ticketStatus: "with_person" },
  ),
  example(
    "post-change E1 rain jacket $172 now needs approval",
    { order: jacket, virtualNow: onDay("2026-12-01", 13), policy: BRIEF_CHANGE_POLICY },
    { action: "refund", amountCents: 17200, needsApproval: true, clauses: ["R1", "R5", "R10"] },
  ),
  example(
    "post-change E3 boots day 55 → offer $167.20 credit or exchange",
    { order: boots, virtualNow: onDay("2026-10-20", 55), policy: BRIEF_CHANGE_POLICY },
    { action: "credit_or_exchange_offer", amountCents: 16720 },
  ),
];

/** Run each example through `decide()` and compare the parts it pins down. */
export function checkDecisions(examples: readonly DecisionExample[] = DECISION_EXAMPLES): ExampleResult[] {
  return examples.map((ex) => {
    let decision: TicketDecision;
    try {
      decision = decide(ex.input);
    } catch (err) {
      return { name: ex.name, passed: false, detail: `decide() threw: ${errorMessage(err)}` };
    }
    const wrong = Object.entries(ex.expected)
      .filter(([key, want]) => JSON.stringify(decision[key as keyof TicketDecision]) !== JSON.stringify(want))
      .map(([key, want]) => `${key}: wanted ${JSON.stringify(want)}, got ${JSON.stringify(decision[key as keyof TicketDecision])}`);
    return { name: ex.name, passed: wrong.length === 0, detail: wrong.join("; ") || "as expected" };
  });
}
