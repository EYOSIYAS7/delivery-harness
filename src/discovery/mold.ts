import type { Order } from "../orders/order-store.js";
import {
  DISCOVERY_QUESTIONS,
  MOLD_ENTRIES,
  PERSONA_NAMES,
  type DiscoveryQuestion,
  type Fact,
  type MoldEntry,
} from "./halden-trail.js";

export const MOLD_VERSION = "v1";

/** The answer each question got, by question id (questions nobody answered are absent). */
export type Answers = ReadonlyMap<string, string>;

/**
 * The mold, written from the brief plus the persona answers. Every entry names the answer
 * behind it. An answer that states a number the brief does not (e.g. a $200 limit where the
 * brief says $250) is a contradiction: both are kept and the persona wins. Open decisions show
 * their default and reason, replaced by the persona's choice when the answer reads as one.
 */
export function writeMold(order: Order, answers: Answers, asked: number, conversationPath: string, worldTools: readonly string[]): string {
  const rendered = MOLD_ENTRIES.map((entry) => renderEntry(entry, answers));
  const counts = {
    personaBacked: rendered.filter((r) => r.source === "persona").length,
    contradictions: rendered.filter((r) => r.contradiction).length,
    defaults: rendered.filter((r) => r.source === "default").length,
  };
  return [
    `# Mold ${MOLD_VERSION}: ${order.clientName}`,
    "",
    `- Product: \`${order.productId}\``,
    `- Order: \`${order.orderId}\` (run \`${order.runId}\`), virtual time ${order.virtualNow}`,
    `- Conversation: \`${conversationPath}\` (${asked} questions asked, ${answers.size} answered)`,
    `- Rules resting on a persona answer: ${counts.personaBacked}; contradictions with the brief (persona wins): ${counts.contradictions}; defaults still standing: ${counts.defaults}`,
    "",
    "## What it does",
    "",
    `> ${order.requestText.replace(/\n/g, "\n> ")}`,
    "",
    "Reads each return or refund ticket, checks the order, applies the returns policy below, refunds or offers credit or an exchange, asks the customer when something is missing, and hands the odd ones to a person. Every decision names the clauses it rests on.",
    "",
    "## Services",
    "",
    "The world's tools, as its `tools/list` gave them at discovery:",
    "",
    ...worldTools.map((name) => `- \`${name}\``),
    "",
    "## Rules and decisions",
    "",
    ...rendered.flatMap((r) => [...r.lines, ""]),
  ].join("\n");
}

interface Rendered {
  lines: string[];
  source: "persona" | "brief" | "default";
  contradiction: boolean;
}

function renderEntry(entry: MoldEntry, answers: Answers): Rendered {
  const behind = DISCOVERY_QUESTIONS.filter((q) => q.about.includes(entry.id));
  const answered = behind.flatMap((q) => {
    const answer = answers.get(q.id);
    return answer === undefined ? [] : [{ question: q, answer }];
  });
  const lines = [`### ${entry.title}`, ""];
  if (entry.brief) lines.push(`- **Brief:** ${entry.brief}`);
  if (entry.default) lines.push(`- **Default:** ${entry.default.value} *Reason:* ${entry.default.reason}`);
  for (const { question, answer } of answered) {
    lines.push(`- **${PERSONA_NAMES[question.persona]}** (\`${question.id}\`): "${oneLine(answer)}"`);
  }
  if (behind.length === 0) lines.push("- No question was asked about this.");

  if (entry.default) {
    for (const { question, answer } of answered) {
      const option = entry.default.options?.find((o) => o.when.some((pattern) => pattern.test(answer)));
      if (option) {
        lines.push(`- **Decided by ${firstName(question)}:** ${option.value} (replaces the default)`);
        return { lines, source: "persona", contradiction: false };
      }
    }
    lines.push(
      answered.length === 0
        ? "- **Default stands:** nobody answered this. To confirm with the client."
        : "- **Default stands:** the answer above was not read as a clear choice. To confirm with the client.",
    );
    return { lines, source: "default", contradiction: false };
  }

  if (answered.length === 0) {
    lines.push("- **Rule:** as the brief says (nobody answered).");
    return { lines, source: "brief", contradiction: false };
  }
  for (const { question, answer } of answered) {
    const differing = differingFacts(entry, question, answer);
    if (differing.length > 0) {
      lines.push(
        `- **Contradiction, persona wins:** ${firstName(question)} stated ${[...new Set(differing.map(formatFact))].join(", ")} where the brief says ${(entry.facts ?? []).map(formatFact).join(", ")}. Rule: as ${firstName(question)} said above; the brief's version is kept for reference.`,
      );
      return { lines, source: "persona", contradiction: true };
    }
  }
  lines.push(`- **Rule:** as the brief says, confirmed by ${[...new Set(answered.map((a) => firstName(a.question)))].join(" and ")}.`);
  return { lines, source: "persona", contradiction: false };
}

/**
 * Numbers the answer states, in a unit this entry has brief facts for, that match none of the
 * facts behind the question (all the entries it is about). Those are where the persona and
 * the brief disagree.
 */
function differingFacts(entry: MoldEntry, question: DiscoveryQuestion, answer: string): Fact[] {
  const units = new Set((entry.facts ?? []).map((f) => f.unit));
  const known = MOLD_ENTRIES.filter((e) => question.about.includes(e.id)).flatMap((e) => e.facts ?? []);
  return statedFacts(answer).filter(
    (f) => units.has(f.unit) && !known.some((k) => k.unit === f.unit && k.value === f.value),
  );
}

export function statedFacts(text: string): Fact[] {
  const facts: Fact[] = [];
  for (const m of text.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g)) {
    facts.push({ unit: "cents", value: Math.round(Number(m[1]!.replace(/,/g, "")) * 100) });
  }
  for (const m of text.matchAll(/\b(\d+)\s*days?\b/gi)) facts.push({ unit: "days", value: Number(m[1]) });
  for (const m of text.matchAll(/\bday\s+(\d+)\b/gi)) facts.push({ unit: "days", value: Number(m[1]) });
  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:%|percent\b)/gi)) facts.push({ unit: "percent", value: Number(m[1]) });
  return facts;
}

function formatFact(f: Fact): string {
  if (f.unit === "cents") return `$${(f.value / 100).toFixed(f.value % 100 === 0 ? 0 : 2)}`;
  if (f.unit === "percent") return `${f.value}%`;
  return `${f.value} days`;
}

function firstName(q: DiscoveryQuestion): string {
  return PERSONA_NAMES[q.persona].split(" ")[0]!;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/"/g, "'");
}
