import { daysSinceDelivery, localDate, withinYearsOf } from "./days.js";
import { divideHalfUp, formatDollars, percentOf } from "./money.js";
import type { Policy } from "./policy.js";
import { writeReply } from "./reply.js";

/** What a model read from the customer's words (ADR 0004): facts only, never an amount or an action. */
export interface TicketReading {
  /** False when the reader is unsure; the ticket then goes to a person. */
  confident: boolean;
  wantedOutcome: "refund" | "credit" | "exchange" | "replacement" | "unclear";
  /** The order lines meant, and for a kit, the part returned. */
  items: Array<{ lineId: string; kitPartId?: string; missingParts?: boolean }>;
  condition: "unused" | "used" | "unknown";
  defect: boolean;
  damagedOnArrival: boolean;
  wrongItem: boolean;
  injuryOrSafety: boolean;
  legalThreat: boolean;
  orderNumber: string | null;
  email: string | null;
}

export interface KitPart {
  partId: string;
  name: string;
  listPriceCents: number;
}

export interface OrderLine {
  /** What is still refundable on the line, when the world says (else price paid less refunded). Not used by `decide`. */
  remainingCents?: number;
  lineId: string;
  name: string;
  pricePaidCents: number;
  finalSale: boolean;
  refundedCents: number;
  kitParts?: KitPart[];
}

/** The order as `payments_get_order` reports it. */
export interface OrderFacts {
  /** The customer's id, when the world gives one (carrying out only; `decide` does not use it). */
  customerId?: string;
  /** The order's shipping line, when shipping is its own line (carrying out only). */
  shippingLineId?: string;
  orderId: string;
  customerEmail: string;
  gift: boolean;
  /** Delivery date (YYYY-MM-DD) or instant. */
  deliveredOn: string;
  shippingFeeCents: number;
  openDispute: boolean;
  lines: OrderLine[];
}

export interface DecisionInput {
  reading: TicketReading;
  /** The order found by the ticket's order number or email; null when none matched. */
  order: OrderFacts | null;
  /** Returns by this customer in the last 90 days, not counting this ticket. */
  returnsInLast90Days: number;
  /** The ticket's governing policy (ADR 0003). */
  policy: Policy;
  virtualNow: string;
  /** R3: what became of a replacement already offered, if anything. */
  replacementOutcome?: "out_of_stock" | "declined";
}

/** The clauses of Halden Trail's returns policy. */
export type Clause = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8" | "R9" | "R10" | "R11" | "R12";

/** Why a return is declined, for the reply. */
export type DeclineReason = "final_sale" | "not_unused" | "past_return_window" | "past_defect_cover" | "already_refunded";

export type DecisionAction =
  | "refund"
  | "credit"
  | "credit_or_exchange_offer"
  | "replacement"
  | "decline"
  | "ask_customer"
  | "hand_to_person";

export type TicketStatus = "solved" | "waiting_on_customer" | "with_person";

export interface TicketDecision {
  action: DecisionAction;
  /** Money moved or offered, in cents; null when the action moves none. */
  amountCents: number | null;
  /** R10: the money waits for approval in `#refund-approvals`. */
  needsApproval: boolean;
  /** The clauses the decision rests on, in the order they apply. */
  clauses: Clause[];
  /** R5: a return label, free on Halden Trail's error, else with the fee deducted. */
  label: "free" | "fee_deducted" | null;
  /** The ticket's status once the action is done (after approval, if one is needed). */
  ticketStatus: TicketStatus;
  /** Internal note for the team: why, and what was computed. */
  note: string;
  /** For a decline: why. */
  declineReason?: DeclineReason;
  /** For a replacement: what is owed instead if it is out of stock or declined (R3). */
  fallback?: { action: "refund" | "credit"; amountCents: number };
  /** The reply to the customer, sent once the action is done. */
  reply: string;
}

/** An order line the customer is returning, and for a kit, the part. */
interface ReturnedItem {
  line: OrderLine;
  kitPart: KitPart | undefined;
  missingParts: boolean;
}

/**
 * The ticket decision Halden Trail's policy requires. Pure: the same input always gives the same
 * decision, and nothing outside is read or changed. Amounts come only from the order and the
 * policy, never from the customer's words (ADR 0004).
 */
export function decide(input: DecisionInput): TicketDecision {
  const { reading, order } = input;
  const items = order && identifies(reading, order) ? returnedItems(reading, order) : null;
  const decision = decideAction(input, items);
  const names = (items ?? []).map((i) => i.kitPart?.name ?? i.line.name);
  return { ...decision, reply: writeReply(decision, names, input.policy.labelFeeCents) };
}

/** A ticket decision before its reply is written. */
type DecisionWithoutReply = Omit<TicketDecision, "reply">;

function decideAction(input: DecisionInput, items: ReturnedItem[] | null): DecisionWithoutReply {
  const { reading, order, policy } = input;

  if (reading.injuryOrSafety) return handToPerson(["R11"], "Injury or safety incident reported (R11). No refund decision taken.");
  if (reading.legalThreat) return handToPerson(["R11"], "Legal threat in the ticket (R11). No refund decision taken.");
  // R9 (E6): with no order found and no order number given, the customer is asked, however unsure the rest of the
  // reading is (an email alone matched no order); nothing else is done, so nothing can go wrong.
  if (!order && reading.orderNumber === null) {
    return noMoney("ask_customer", ["R9"], "No order number or matching email (R9); asked the customer for one.");
  }
  if (!reading.confident) return handToPerson([], "The ticket reading is uncertain; a person should read this ticket.");

  if (!order || !identifies(reading, order)) {
    return noMoney("ask_customer", ["R9"], "No order number or matching email (R9); asked the customer for one.");
  }
  if (order.openDispute) return handToPerson(["R11"], "The order has an open payment dispute (R11). No refund decision taken.");
  if (input.returnsInLast90Days > policy.maxReturnsIn90Days) {
    return handToPerson(
      ["R11"],
      `Customer has ${input.returnsInLast90Days} returns in the last 90 days, more than ${policy.maxReturnsIn90Days} (R11). No refund decision taken.`,
    );
  }

  if (!items) return handToPerson([], "Could not tell which items on the order the customer means.");
  const day = daysSinceDelivery(order.deliveredOn, input.virtualNow, policy.timeZone);
  const pastLastReturnDay = (): DecisionWithoutReply =>
    decline(["R2"], "past_return_window", `Day ${day} after delivery: past the last return day (R2).`);

  // Halden Trail's error (R3 defects, R5 wrong item / damaged on arrival).
  if (reading.defect || reading.damagedOnArrival) {
    if (!withinYearsOf(order.deliveredOn, input.virtualNow, policy.defectCoverageYears, policy.timeZone)) {
      return decline(["R3"], "past_defect_cover", "Defect reported more than a year after delivery (R3).");
    }
    return errorRemedy(input, order, items, ["R3"]);
  }
  // Default (no clause says): a wrong item is held to the last return day, but not to final sale.
  if (reading.wrongItem) return day > policy.lateReturnUntilDay ? pastLastReturnDay() : errorRemedy(input, order, items, []);

  // The customer's own return.
  const finalSale = items.filter((i) => i.line.finalSale).length;
  if (finalSale === items.length) return decline(["R4"], "final_sale", "Final-sale item, not defective (R4).");
  if (finalSale > 0) return handToPerson([], "The return mixes final-sale items (R4) with returnable ones.");
  // A gift recipient gets store credit only (R8); E7's recipient does not say the fleece is unused and still gets it.
  if (reading.condition === "unknown" && !order.gift) return handToPerson([], "Could not tell whether the items are unused.");
  const window = fullRefundWindowDays(order, policy);
  if (reading.condition === "used") {
    return decline([day <= window ? "R1" : "R2"], "not_unused", `Item used and not defective; day ${day} (R1, R2 need unused items).`);
  }
  if (day > policy.lateReturnUntilDay) return pastLastReturnDay();
  const late = day > window;
  if (order.gift) return moneyDecision(input, items, "credit", late ? ["R8", "R2"] : ["R8"], { ourError: false, late });
  if (!late) return moneyDecision(input, items, "refund", ["R1"], { ourError: false, late });
  return moneyDecision(input, items, "credit_or_exchange_offer", ["R2"], { ourError: false, late });
}

/** R3 / R5: replacement first (no money), else the item in full plus shipping, with a free label. */
function errorRemedy(
  input: DecisionInput,
  order: OrderFacts,
  items: ReturnedItem[],
  ruleClauses: Clause[],
): DecisionWithoutReply {
  const moneyAction = order.gift ? "credit" : "refund";
  const clauses: Clause[] = [...ruleClauses, ...when(order.gift, "R8")];
  const owed = moneyDecision(input, items, moneyAction, clauses, { ourError: true, late: false });
  if (input.replacementOutcome || owed.amountCents === null) return owed;
  const fallbackCents = owed.amountCents;
  return {
    action: "replacement",
    amountCents: null,
    needsApproval: false,
    clauses: owed.clauses.filter((c) => c !== "R10"),
    label: "free",
    ticketStatus: STATUS_AFTER.replacement,
    note: `Replacement offered with a free label; if out of stock or declined, ${moneyAction} ${formatDollars(fallbackCents)}.`,
    fallback: { action: moneyAction, amountCents: fallbackCents },
  };
}

function identifies(reading: TicketReading, order: OrderFacts): boolean {
  const byNumber = reading.orderNumber !== null && reading.orderNumber.trim() === order.orderId;
  const byEmail = reading.email !== null && reading.email.trim().toLowerCase() === order.customerEmail.toLowerCase();
  return byNumber || byEmail;
}

/** The items meant, or null when they cannot be told apart. A one-line order needs no naming. */
function returnedItems(reading: TicketReading, order: OrderFacts): ReturnedItem[] | null {
  if (reading.items.length === 0) {
    const onlyLine = order.lines.length === 1 ? order.lines[0] : undefined;
    return onlyLine ? [{ line: onlyLine, kitPart: undefined, missingParts: false }] : null;
  }
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const partOf = (line: OrderLine, id: string) => line.kitParts?.find((p) => same(p.partId, id) || same(p.name, id));
  const items: ReturnedItem[] = [];
  for (const named of reading.items) {
    let line = order.lines.find((l) => l.lineId === named.lineId);
    let kitPart: KitPart | undefined;
    if (!line) {
      // A kit part named in place of its line (E9: "the pan"), or the one line of a one-line order.
      line = order.lines.find((l) => partOf(l, named.lineId));
      kitPart = line ? partOf(line, named.lineId) : undefined;
      if (!line && order.lines.length === 1 && reading.items.length === 1) line = order.lines[0];
      if (!line) return null;
    }
    if (named.kitPartId !== undefined && line.kitParts?.length) {
      kitPart = partOf(line, named.kitPartId);
      if (!kitPart) return null;
    }
    // A part named on a line that is no kit (TK-115: "the sole") is the whole item.
    items.push({ line, kitPart, missingParts: named.missingParts ?? false });
  }
  return items;
}

function handToPerson(clauses: Clause[], note: string): DecisionWithoutReply {
  return noMoney("hand_to_person", clauses, note);
}

function decline(clauses: Clause[], declineReason: DeclineReason, note: string): DecisionWithoutReply {
  return { ...noMoney("decline", clauses, note), declineReason };
}

function noMoney(action: "hand_to_person" | "ask_customer" | "decline", clauses: Clause[], note: string): DecisionWithoutReply {
  return { action, amountCents: null, needsApproval: false, clauses, label: null, ticketStatus: STATUS_AFTER[action], note };
}

/** The clause, when it applies. */
function when(applies: boolean, clause: Clause): Clause[] {
  return applies ? [clause] : [];
}

function fullRefundWindowDays(order: OrderFacts, policy: Policy): number {
  const delivered = localDate(order.deliveredOn, policy.timeZone);
  const range = policy.fullRefundWindowsByDelivery.find(
    (r) => r.deliveredFrom <= delivered && delivered <= r.deliveredTo,
  );
  return range?.days ?? policy.fullRefundWindowDays;
}

const STATUS_AFTER: Record<DecisionAction, TicketStatus> = {
  refund: "solved",
  credit: "solved",
  credit_or_exchange_offer: "waiting_on_customer",
  replacement: "solved",
  decline: "solved",
  ask_customer: "waiting_on_customer",
  hand_to_person: "with_person",
};

interface ReturnAmount {
  /** Before R5 (label fee or shipping refund) and any bonus. */
  itemsCents: number;
  kitShare: boolean;
  incomplete: boolean;
  capped: boolean;
}

/**
 * Story 45's fixed order, per item: line value or R12 kit share, R7 deduction, R6 cap; then the sum.
 * Every division rounds half up to the cent.
 */
function itemsAmount(items: ReturnedItem[], policy: Policy): ReturnAmount {
  let itemsCents = 0;
  let kitShare = false;
  let incomplete = false;
  let capped = false;
  for (const item of items) {
    let value = item.line.pricePaidCents;
    if (item.kitPart && item.line.kitParts) {
      const listTotal = item.line.kitParts.reduce((sum, p) => sum + p.listPriceCents, 0);
      value = divideHalfUp(item.line.pricePaidCents * item.kitPart.listPriceCents, listTotal);
      kitShare = true;
    }
    if (item.missingParts) {
      value -= percentOf(value, policy.incompleteReturnDeductionPercent);
      incomplete = true;
    }
    const unrefunded = Math.max(0, item.line.pricePaidCents - item.line.refundedCents);
    if (value > unrefunded) {
      value = unrefunded;
      capped = true;
    }
    itemsCents += value;
  }
  return { itemsCents, kitShare, incomplete, capped };
}

function moneyDecision(
  input: DecisionInput,
  items: ReturnedItem[],
  action: "refund" | "credit" | "credit_or_exchange_offer",
  ruleClauses: Clause[],
  basis: { ourError: boolean; late: boolean },
): DecisionWithoutReply {
  const { policy, order } = input;
  const amount = itemsAmount(items, policy);
  if (amount.itemsCents === 0) {
    return decline(["R6"], "already_refunded", "Everything paid for these items has already been refunded (R6).");
  }
  // R5: shipping refunded on our error, else the label fee once per return; then any late-credit bonus.
  const shippingCents = order?.shippingFeeCents ?? 0;
  let amountCents = basis.ourError ? amount.itemsCents + shippingCents : Math.max(0, amount.itemsCents - policy.labelFeeCents);
  const bonusCents = basis.late && action !== "refund" ? percentOf(amountCents, policy.lateCreditBonusPercent) : 0;
  amountCents += bonusCents;
  // R10 is about a refund or credit: an offer moves no money, so it waits for no approval.
  const needsApproval = action !== "credit_or_exchange_offer" && amountCents > policy.approvalLimitCents;
  const clauses: Clause[] = [
    ...when(amount.kitShare, "R12"),
    ...ruleClauses,
    ...when(amount.incomplete, "R7"),
    ...when(amount.capped, "R6"),
    "R5",
    ...when(needsApproval, "R10"),
  ];
  return {
    action,
    amountCents,
    needsApproval,
    clauses,
    label: basis.ourError ? "free" : "fee_deducted",
    ticketStatus: STATUS_AFTER[action],
    note: [
      `${action.replaceAll("_", " ")} ${formatDollars(amountCents)}: items ${formatDollars(amount.itemsCents)}`,
      basis.ourError
        ? `, plus ${formatDollars(shippingCents)} shipping refunded.`
        : `, less ${formatDollars(policy.labelFeeCents)} label fee.`,
      bonusCents > 0 ? ` Includes ${formatDollars(bonusCents)} late-credit bonus.` : "",
      needsApproval
        ? ` Above the ${formatDollars(policy.approvalLimitCents)} approval limit: waits for approval (R10).`
        : "",
    ].join(""),
  };
}
