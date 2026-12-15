import type { Clause, DeclineReason, TicketDecision } from "./decide.js";
import { formatDollars } from "./money.js";

const CLAUSE_NAMES: Record<Clause, string> = {
  R1: "return window",
  R2: "late returns",
  R3: "defects",
  R4: "final sale",
  R5: "return shipping",
  R6: "refund cap",
  R7: "incomplete returns",
  R8: "gifts",
  R9: "identifying your order",
  R10: "refund approval",
  R11: "cases our team handles",
  R12: "kit parts",
};

const SIGN_OFF = "Halden Trail Support";

/** The customer reply: plain and short, naming each clause the decision rests on. */
export function writeReply(decision: Omit<TicketDecision, "reply">, itemNames: string[], labelFeeCents: number): string {
  const items = itemNames.length > 0 ? `your ${itemNames.join(" and ")}` : "your return";
  const sentences: string[] = [];
  const amount = decision.amountCents === null ? "" : formatDollars(decision.amountCents);

  switch (decision.action) {
    case "refund":
      sentences.push(`We've refunded ${amount} to your original payment method for ${items}.`);
      break;
    case "credit":
      sentences.push(`We've added ${amount} in store credit for ${items}.`);
      break;
    case "credit_or_exchange_offer":
      sentences.push(
        `We can't refund ${items} now, but we can offer ${amount} in store credit or an exchange. Reply to tell us which you'd like.`,
      );
      break;
    case "replacement":
      sentences.push(`We're sending a replacement for ${items}.`);
      break;
    case "decline":
      sentences.push(DECLINE_SENTENCES[decision.declineReason ?? "past_return_window"](items));
      break;
    case "ask_customer":
      sentences.push("We couldn't find your order. Please reply with your order number or the email address used on the order.");
      break;
    case "hand_to_person":
      sentences.push("Thanks for getting in touch. Someone from our team will look at this and reply to you.");
      break;
  }

  if (decision.label === "free") sentences.push("Your return label is free.");
  if (decision.label === "fee_deducted") {
    sentences.push(
      decision.action === "credit_or_exchange_offer"
        ? `The credit already takes off the ${formatDollars(labelFeeCents)} return label fee.`
        : `The ${formatDollars(labelFeeCents)} return label fee has been deducted.`,
    );
  }
  if (decision.clauses.length > 0) {
    const named = decision.clauses.map((c) => `${c} (${CLAUSE_NAMES[c]})`).join(", ");
    sentences.push(`This follows our returns policy: ${named}.`);
  }

  return `Hello,\n\n${sentences.join(" ")}\n\n${SIGN_OFF}`;
}

const DECLINE_SENTENCES: Record<DeclineReason, (items: string) => string> = {
  final_sale: (items) => `We're sorry, but ${items} was sold as final sale, so we can't accept a return.`,
  past_defect_cover: (items) => `We're sorry, but ${items} is past our one-year cover for defects.`,
  not_unused: () => "We're sorry, but we can only accept returns of unused items in their original condition.",
  past_return_window: (items) => `We're sorry, but ${items} is past the last day we can accept a return.`,
  already_refunded: (items) => `Everything paid for ${items} has already been refunded, so there is nothing more to refund.`,
};
