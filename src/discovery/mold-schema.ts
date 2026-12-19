import { withContractKinds } from "./contract-kinds.js";
import { z } from "zod";

/**
 * The mold (spec stories 13, 14): what the client wants, as rules each resting on a person's answer
 * (person and question number) or marked as a default with its reason. `mold.json` is what the builder
 * and the examiner read; `mold.md` is the same thing for a person. The harness fills the parts it knows
 * for certain (tool names from `tools/list`, the conversation behind it); the model writes the rest.
 */

export const MOLD_VERSION = "v1";

/** The next mold version after `v3`: `v4`. */
export const nextMoldVersion = (version: string): string => `v${Number(version.replace(/^v/, "")) + 1}`;

const answerRef = z.object({ person: z.string().min(1), question: z.number().int().positive() });

const source = z
  .object({
    kind: z.enum(["answer", "brief", "policy_page", "default"]),
    /** For `answer`: the people's answers this rests on. */
    answers: z.array(answerRef).optional(),
    /** For `policy_page`: the page id. */
    page_id: z.string().optional(),
    /** For `default`: why the harness chose it. */
    reason: z.string().optional(),
  })
  .superRefine((s, ctx) => {
    if (s.kind === "answer" && !s.answers?.length) ctx.addIssue({ code: "custom", message: "a rule resting on an answer names it: answers [{person, question}]" });
    if (s.kind === "policy_page" && !s.page_id) ctx.addIssue({ code: "custom", message: "a rule resting on a policy page names it: page_id" });
    if (s.kind === "default" && !s.reason?.trim()) ctx.addIssue({ code: "custom", message: "a DEFAULT names its reason" });
  });

const contradiction = z.object({
  /** What the other side said or showed. */
  other_side: z.string().min(1),
  /** Where it came from: a policy page, the brief, another person's answer. */
  other_source: z.string().min(1),
  winner: z.enum(["person", "policy_page", "brief"]),
  why: z.string().min(1),
});

export const moldSchema = z.object({
  summary: z.string().min(1),
  /** The delivery kinds the app receives, and the fields of each payload. */
  delivery_kinds: z.array(z.object({ kind: z.string().min(1), payload_fields: z.array(z.string()), description: z.string().min(1) })).min(1),
  channels: z.array(z.object({ name: z.string().min(1), use: z.string().min(1) })),
  approval: z.object({
    /** In minor units; null when nobody gave one. */
    limit_minor: z.number().int().nonnegative().nullable(),
    currency: z.string().min(1),
    rule: z.string().min(1),
    source,
  }),
  time_zones: z.array(z.object({ subject: z.string().min(1), tz: z.string().min(1), source })),
  money: z.object({ unit: z.literal("minor"), currency: z.string().min(1), note: z.string().min(1) }),
  rules: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        statement: z.string().min(1),
        source,
        contradiction: contradiction.optional(),
        /** Set by a change order on a rule it added or changed (ADR 0003): from when it holds, and what held before. */
        change: z
          .object({
            order_id: z.string().min(1),
            effective_from: z.string().min(1),
            previous_statement: z.string().nullable(),
          })
          .optional(),
      }),
    )
    .min(1),
});

export type MoldBody = z.infer<typeof moldSchema>;
export type MoldSource = z.infer<typeof source>;

/** The whole mold as `mold.json` holds it. */
export interface Mold extends MoldBody {
  version: string;
  client: string;
  product_id: string;
  order_id: string;
  run_id: string;
  virtual_now: string;
  /** Tool names as each token's `tools/list` gave them (never typed in). */
  tools: { factory: string[]; app: string[] };
  conversation: { path: string; questions: number; answers: number };
  counts: { rules: number; defaults: number; contradictions: number };
}

/** One answered question, as the mold's checks and the model's prompts see it. */
export interface Exchange {
  number: number;
  person: string;
  topic: string;
  question: string;
  answer: string;
}

/**
 * What the schema cannot check: every cited answer exists and was given by the person named, every policy page
 * exists, and rule ids are unique. Returns the problems, empty when the mold stands.
 */
export function moldProblems(body: MoldBody, exchanges: readonly Exchange[], pageIds: readonly string[]): string[] {
  const problems: string[] = [];
  const byNumber = new Map(exchanges.map((e) => [e.number, e]));
  const check = (where: string, s: MoldSource) => {
    for (const ref of s.answers ?? []) {
      const e = byNumber.get(ref.question);
      if (!e) problems.push(`${where} cites question ${ref.question}, which has no answer on file`);
      else if (e.person !== ref.person) problems.push(`${where} cites question ${ref.question} as ${ref.person}'s, but ${e.person} answered it`);
    }
    if (s.kind === "policy_page" && s.page_id && !pageIds.includes(s.page_id)) problems.push(`${where} cites policy page ${s.page_id}, which was not read`);
  };
  const seen = new Set<string>();
  for (const r of body.rules) {
    if (seen.has(r.id)) problems.push(`rule id ${r.id} is used twice`);
    seen.add(r.id);
    check(`rule ${r.id}`, r.source);
  }
  check("the approval limit", body.approval.source);
  for (const z of body.time_zones) check(`time zone ${z.subject}`, z.source);
  return problems;
}

export function finishMold(body: MoldBody, facts: Omit<Mold, keyof MoldBody | "counts">): Mold {
  const all = body.rules;
  return {
    ...body,
    delivery_kinds: withContractKinds(body.delivery_kinds),
    ...facts,
    counts: { rules: all.length, defaults: all.filter((r) => r.source.kind === "default").length, contradictions: all.filter((r) => r.contradiction).length },
  };
}

const sourceText = (s: MoldSource): string => {
  if (s.kind === "answer") return (s.answers ?? []).map((a) => `${a.person} (Q${a.question})`).join(", ");
  if (s.kind === "policy_page") return `policy page \`${s.page_id}\``;
  if (s.kind === "brief") return "the brief";
  return `**DEFAULT** — ${s.reason}`;
};

/** `mold.md`: the same facts as `mold.json`, for a person. */
export function renderMold(m: Mold): string {
  const lines: string[] = [
    `# Mold ${m.version}: ${m.client}`,
    "",
    `- Product: \`${m.product_id}\``,
    `- Order: \`${m.order_id}\` (run \`${m.run_id}\`), virtual time ${m.virtual_now}`,
    `- Conversation: \`${m.conversation.path}\` (${m.conversation.questions} questions asked, ${m.conversation.answers} answered)`,
    `- Rules: ${m.counts.rules}; defaults standing: ${m.counts.defaults}; contradictions kept with both sides: ${m.counts.contradictions}`,
    "",
    "## What it does",
    "",
    m.summary,
    "",
    "## Rules",
    "",
  ];
  for (const r of m.rules) {
    lines.push(`### ${r.id} ${r.title}`, "", r.statement, "", `- **Rests on:** ${sourceText(r.source)}`);
    if (r.change) {
      lines.push(`- **Changed by order \`${r.change.order_id}\`, from ${r.change.effective_from}.** ${r.change.previous_statement ? `Before: ${r.change.previous_statement}` : "A new rule."} Tickets opened before ${r.change.effective_from} keep the earlier rule.`);
    }
    if (r.contradiction) {
      lines.push(`- **Contradiction:** ${r.contradiction.other_side} (${r.contradiction.other_source}). Winner: ${r.contradiction.winner}. ${r.contradiction.why}`);
    }
    lines.push("");
  }
  lines.push(
    "## Approval",
    "",
    `${m.approval.rule} Limit: ${m.approval.limit_minor === null ? "none given" : `${m.approval.limit_minor} minor units ${m.approval.currency}`}. Rests on: ${sourceText(m.approval.source)}.`,
    "",
    "## Money",
    "",
    `Integer ${m.money.unit} units (${m.money.currency}). ${m.money.note}`,
    "",
    "## Time zones",
    "",
    ...(m.time_zones.length ? m.time_zones.map((z) => `- ${z.subject}: \`${z.tz}\` (${sourceText(z.source)})`) : ["- none stated"]),
    "",
    "## Deliveries the app receives",
    "",
    ...m.delivery_kinds.map((d) => `- \`${d.kind}\` (${d.payload_fields.map((f) => `\`${f}\``).join(", ") || "no fields"}): ${d.description}`),
    "",
    "## Channels",
    "",
    ...(m.channels.length ? m.channels.map((c) => `- \`${c.name}\`: ${c.use}`) : ["- none"]),
    "",
    "## Tools",
    "",
    "As each token's `tools/list` gave them at discovery.",
    "",
    `- Factory token: ${m.tools.factory.map((t) => `\`${t}\``).join(", ")}`,
    `- App token: ${m.tools.app.length ? m.tools.app.map((t) => `\`${t}\``).join(", ") : "(not read)"}`,
    "",
  );
  return lines.join("\n");
}
