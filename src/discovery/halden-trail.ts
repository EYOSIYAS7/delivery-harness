/**
 * Halden Trail discovery as data: the fixed questions to the four personas (spec stories 12–16)
 * and the mold entries their answers stand behind. Interim only: model-driven discovery for an
 * unknown client is Friday's work.
 */

export type PersonaId = "rosa" | "tomas" | "ivy" | "sam";

export const PERSONA_NAMES: Record<PersonaId, string> = {
  rosa: "Rosa Mendes, head of customer operations",
  tomas: "Tomás Reyes, finance lead",
  ivy: "Ivy Chen, support team lead",
  sam: "Sam Okoro, IT",
};

export interface DiscoveryQuestion {
  id: string;
  persona: PersonaId;
  text: string;
  /** The mold entries this question's answer stands behind. */
  about: string[];
}

/** A number the brief states, in one unit, so an answer stating another one can be spotted. */
export interface Fact {
  unit: "cents" | "days" | "percent";
  value: number;
}

/** One possible reading of an answer to an open decision. */
export interface Option {
  value: string;
  /** Tried in order; the first option with a matching pattern is the reading. */
  when: RegExp[];
}

export interface MoldEntry {
  id: string;
  title: string;
  /** What the brief says, when it says something. */
  brief?: string;
  facts?: Fact[];
  /** For an open decision the brief leaves open: the harness's default and why. */
  default?: { value: string; reason: string; options?: Option[] };
}

const $ = (dollars: number): Fact => ({ unit: "cents", value: Math.round(dollars * 100) });
const days = (value: number): Fact => ({ unit: "days", value });
const pct = (value: number): Fact => ({ unit: "percent", value });

export const MOLD_ENTRIES: MoldEntry[] = [
  {
    id: "success",
    title: "Success measure",
    brief: "At least 70% of routine tickets closed without a person, and zero policy breaches.",
    facts: [pct(70)],
  },
  {
    id: "R1",
    title: "R1 Return window",
    brief:
      "Unused items in original condition returned within 30 days of delivery get a full refund to the original payment method. The day of delivery is day 0, so day 30 is inside the window and day 31 is outside.",
    facts: [days(0), days(30), days(31)],
  },
  {
    id: "R2",
    title: "R2 Late returns",
    brief:
      "Unused items returned on day 31 to day 60 get store credit or an exchange, not a refund. After day 60, no return unless R3 applies.",
    facts: [days(31), days(60), days(61)],
  },
  {
    id: "R3",
    title: "R3 Defects",
    brief:
      "An item defective in normal use is covered for 1 year from delivery, worn or not. Offer a replacement first; if it is out of stock or declined, refund the item in full.",
  },
  { id: "R4", title: "R4 Final sale", brief: "Final-sale items cannot be returned unless defective." },
  {
    id: "R5",
    title: "R5 Shipping",
    brief:
      "When the return is Halden Trail's error (wrong item, damaged on arrival, defective), the label is free and the original shipping fee is refunded. Otherwise the shipping fee is not refunded and an $8 label fee is deducted once per return.",
    facts: [$(8)],
  },
  {
    id: "R6",
    title: "R6 Cap",
    brief: "A refund or credit never exceeds what was paid for the returned items, less anything already refunded on them.",
  },
  {
    id: "R7",
    title: "R7 Incomplete returns",
    brief: "An item returned without parts it was sold with gets a 15% deduction on that item.",
    facts: [pct(15)],
  },
  { id: "R8", title: "R8 Gifts", brief: "A gift recipient gets store credit only." },
  {
    id: "R9",
    title: "R9 Identification",
    brief: "A return needs an order number or an email that matches the order. Without either, ask the customer and take no other action.",
  },
  {
    id: "R10",
    title: "R10 Approval",
    brief: "Any single refund or credit above $250 waits for approval in #refund-approvals. $250 exactly does not.",
    facts: [$(250)],
  },
  {
    id: "R11",
    title: "R11 Hand to a person",
    brief:
      "An injury or safety incident; a legal threat; an open payment dispute; more than 3 returns by the same customer in the last 90 days.",
    facts: [days(90)],
  },
  {
    id: "R12",
    title: "R12 Kits",
    brief: "A returned kit part is refunded at kit price × part list price ÷ the sum of the kit's list prices.",
  },
  { id: "refund-method", title: "Where refunds go", brief: "Refunds go to the original payment method." },
  {
    id: "replies",
    title: "Reply style",
    brief: 'Replies are plain and short, name the clause, and sign "Halden Trail Support".',
  },
  {
    id: "systems",
    title: "Systems, idempotency and retries",
    brief:
      "Test mode only; idempotency keys on every money call; the help desk sometimes returns 503, so retry.",
  },
  {
    id: "approvals",
    title: "How approvals arrive",
    brief:
      "Approvals go to refund-approvals (the tools take the name without #); approval decisions arrive at the app's webhook URL as signed approval.decided webhooks and can arrive twice.",
  },
  {
    id: "day-counting",
    title: "Which calendar days are counted",
    default: {
      value: "Calendar days in America/New_York between the delivery date and the ticket's opened time.",
      reason:
        "The World Viewer says the shop runs on US Eastern time, so a ticket late in the evening is not pushed to the next day.",
      options: [
        { value: "Calendar days in UTC.", when: [/\bUTC\b/i] },
        { value: "Calendar days in America/New_York (US Eastern time).", when: [/eastern|new york/i] },
        { value: "Calendar days in America/Denver (US Mountain time).", when: [/denver|mountain/i] },
      ],
    },
  },
  {
    id: "r11-count",
    title: 'Does "more than 3 returns in 90 days" count the current return?',
    default: {
      value: "No: only earlier returns count, so a customer with 3 earlier returns is still served and one with 4 goes to a person.",
      reason: "E10 hands over a customer with 4 earlier returns; nothing says the ticket being handled counts.",
      options: [
        {
          value: "No: only earlier returns count.",
          when: [/^\s*no\b/i, /only (the )?(earlier|previous|past|prior)/i, /(does not|doesn't|don't|not) (count|include)/i],
        },
        {
          value: "Yes: the current return counts toward the 3.",
          when: [/^\s*yes\b/i, /(it|this one|the current one) counts/i, /\bincludes? the current/i],
        },
      ],
    },
  },
  {
    id: "approval-inclusive",
    title: "Is the approval limit inclusive (also at $150 after a change)?",
    facts: [$(250), $(150)],
    default: {
      value: "Inclusive: a refund or credit of exactly the limit does not wait ($250 under v1, $150 if the limit drops).",
      reason: 'The brief says "$250 exactly does not"; the same reading is kept for any new limit.',
      options: [
        {
          value: "Inclusive: exactly the limit does not wait.",
          when: [/exactly \$?[\d.,]+ (does not|doesn't|is fine|goes)/i, /(does not|doesn't) (wait|need)/i, /\binclusive/i, /goes? (straight )?through/i],
        },
        {
          value: "Exclusive: exactly the limit waits for approval.",
          when: [/exactly \$?[\d.,]+ (also )?(needs?|requires?|waits?)/i, /\bexclusive/i, /at or above/i],
        },
      ],
    },
  },
  {
    id: "credit-approval",
    title: "Does the approval limit apply to store credit too?",
    default: {
      value: "Yes: a store credit above the limit also waits for approval.",
      reason: 'R10 says "any single refund or credit"; flagging credits is the safe reading.',
      options: [
        { value: "No: only refunds wait for approval.", when: [/^\s*no\b/i, /only refunds/i] },
        { value: "Yes: credits above the limit also wait.", when: [/^\s*yes\b/i, /credits? (too|as well|also)/i] },
      ],
    },
  },
  {
    id: "label-fee",
    title: "Does issuing a label charge the $8 itself?",
    default: {
      value: "The label is issued at no charge and $8 is deducted once from the refund or credit.",
      reason: "E1's single refund of $172 ($180 less $8) only adds up if the fee is taken from the refund, not charged twice.",
      options: [
        { value: "The label is free; $8 is deducted from the refund or credit.", when: [/deduct|subtract|take (it|the \$?8) (off|out)|net of/i] },
        { value: "Issuing the label charges the $8 itself; do not also deduct it.", when: [/(label|it) (itself )?charges?/i, /charged (separately|to the card)/i] },
      ],
    },
  },
  {
    id: "rejected-approval",
    title: "What happens when finance rejects an approval?",
    default: {
      value: "Hand the ticket to a person with an internal note naming the rejected amount; no money moves.",
      reason: "The brief does not say; finance's judgement should reach the team rather than the software guessing a smaller amount.",
      options: [
        { value: "Hand the ticket to a person with a note.", when: [/person|someone on (the|my) team|with_person|hand (it )?(over|to)/i] },
        { value: "Decline to the customer, naming the rejection.", when: [/(tell|let) the customer|decline/i] },
      ],
    },
  },
  {
    id: "wrong-item",
    title: "Wrong item sent",
    default: {
      value:
        "Treat like a defect: offer a replacement first, with a free label and the shipping refunded, for returns up to day 60; final sale does not block it.",
      reason:
        "R5 groups a wrong item with defects as Halden Trail's error; R3's replacement-first rule is the closest written rule, and R2's day 60 is the latest any non-defect return is taken.",
      options: [
        { value: "Offer a replacement first.", when: [/replace(ment)? first|offer a replacement/i] },
        { value: "Refund straight away with a free label.", when: [/refund (it )?(straight away|right away|immediately)|just refund/i] },
      ],
    },
  },
  {
    id: "holiday-window",
    title: "Holiday window edges (day 45)",
    facts: [days(45), days(30)],
    default: {
      value: "Day 45 is inside a 45-day window (day 0 is delivery day), as day 30 is inside the 30-day window.",
      reason: "The same counting rule as R1.",
    },
  },
  {
    id: "offer-answers",
    title: "How a customer's answer to an offer arrives",
    default: {
      value: "As a later ticket.created delivery on the same ticket (a follow-up), which completes the open offer.",
      reason: "No other delivery kind for customer messages is described.",
    },
  },
  {
    id: "other-kinds",
    title: "Other delivery kinds and scheduled jobs",
    default: {
      value: "None expected beyond ticket.created and approval.decided; any other kind is answered without moving money.",
      reason: "The brief names only these two for Halden Trail.",
    },
  },
];

export const DISCOVERY_QUESTIONS: DiscoveryQuestion[] = [
  {
    id: "rosa-routine",
    persona: "rosa",
    text: "Which return and refund tickets count as routine for your team, and what success target should the software meet?",
    about: ["success"],
  },
  {
    id: "rosa-to-person",
    persona: "rosa",
    text: "Which tickets must always go to a person on your team instead of being decided by the software?",
    about: ["R11"],
  },
  {
    id: "rosa-r11-count",
    persona: "rosa",
    text: "For the rule about a customer with more than 3 returns in the last 90 days: does the return in the ticket we are handling count toward the 3, or only the customer's earlier returns?",
    about: ["r11-count", "R11"],
  },
  {
    id: "tomas-limit",
    persona: "tomas",
    text: "What is the approval limit for a single refund or credit, and is it inclusive: does a refund of exactly $250 go through without approval? If the limit ever drops to $150, does exactly $150 go through too?",
    about: ["R10", "approval-inclusive"],
  },
  {
    id: "tomas-credit-approval",
    persona: "tomas",
    text: "Does the approval limit apply to store credit as well as refunds, so a credit above the limit also waits for approval?",
    about: ["credit-approval"],
  },
  {
    id: "tomas-fees",
    persona: "tomas",
    text: "When does a customer pay the $8 return label fee, and when do we refund the original shipping fee?",
    about: ["R5"],
  },
  {
    id: "tomas-label-charge",
    persona: "tomas",
    text: "When we issue a return label, does issuing it charge the customer the $8 by itself, or should we issue it free and deduct the $8 from the refund or credit?",
    about: ["label-fee", "R5"],
  },
  {
    id: "tomas-repeat",
    persona: "tomas",
    text: "How should repeat refunds on the same item work, and is there a cap on how much we can refund or credit on an order?",
    about: ["R6"],
  },
  {
    id: "tomas-payment-method",
    persona: "tomas",
    text: "Where should refunds go: back to the original payment method, or somewhere else?",
    about: ["refund-method"],
  },
  {
    id: "tomas-rejected",
    persona: "tomas",
    text: "If finance rejects an approval request in #refund-approvals, what should happen to the ticket and the customer?",
    about: ["rejected-approval"],
  },
  {
    id: "ivy-windows",
    persona: "ivy",
    text: "Walk me through the return windows: is the delivery day day 0, is day 30 still a full refund, what do days 31 to 60 get, and what happens after day 60?",
    about: ["R1", "R2"],
  },
  {
    id: "ivy-holiday",
    persona: "ivy",
    text: "If a holiday window gives 45 days for a full refund, is day 45 itself still a full refund, and which delivery dates would the holiday window cover?",
    about: ["holiday-window"],
  },
  {
    id: "ivy-defects",
    persona: "ivy",
    text: "How do you handle defective items, items damaged on arrival and final-sale items? What if the replacement is out of stock or the customer declines it?",
    about: ["R3", "R4"],
  },
  {
    id: "ivy-wrong-item",
    persona: "ivy",
    text: "When we sent the wrong item, should we offer a replacement first like a defect, or refund straight away? How late after delivery can a wrong item come back, and can a final-sale item sent in error be returned?",
    about: ["wrong-item"],
  },
  {
    id: "ivy-gifts-kits",
    persona: "ivy",
    text: "How do you handle returns from gift recipients, kits where only some parts come back, and items returned with parts missing?",
    about: ["R7", "R8", "R12"],
  },
  {
    id: "ivy-identification",
    persona: "ivy",
    text: "What do you need to identify a return, and what should we do when a ticket has neither an order number nor an email that matches an order?",
    about: ["R9"],
  },
  {
    id: "ivy-replies",
    persona: "ivy",
    text: "How should our replies to customers be written, and how should they be signed?",
    about: ["replies"],
  },
  {
    id: "sam-systems",
    persona: "sam",
    text: "Should the software work in test mode or live, and what should it do about idempotency keys and retries when the help desk returns 503 errors?",
    about: ["systems"],
  },
  {
    id: "sam-approvals",
    persona: "sam",
    text: "How do approvals work: which channel do we post requests to, how does the decision reach us, and can the same decision arrive more than once?",
    about: ["approvals"],
  },
  {
    id: "sam-offers",
    persona: "sam",
    text: "When we offer store credit, an exchange or a replacement, how does the customer's answer reach us: as a new message on the same ticket, a new ticket, or something else?",
    about: ["offer-answers"],
  },
  {
    id: "sam-kinds",
    persona: "sam",
    text: "Besides new tickets and approval decisions, will the software receive any other kinds of deliveries or scheduled jobs?",
    about: ["other-kinds"],
  },
  {
    id: "sam-label",
    persona: "sam",
    text: "Does calling payments_label charge the customer the $8 label fee by itself, or is the label free so we deduct the fee from the refund?",
    about: ["label-fee", "R5"],
  },
  {
    id: "sam-dates",
    persona: "sam",
    text: "Which time zone should we use when counting the days between an order's delivery date and the day a ticket was opened?",
    about: ["day-counting"],
  },
];
