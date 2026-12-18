import type { Mold } from "../discovery/mold-schema.js";

/** One piece of work, opened as an issue on the product repository. */
export interface PlannedIssue {
  /** The title is the issue's identity: a retried stage finds the issue it already opened by it. */
  title: string;
  body: string;
  /** The mold's rule ids this issue covers (empty for the app-shape issue). */
  rules: string[];
}

/** Rules per issue: small enough for one capped session, few enough issues for the build limit. */
const RULES_PER_ISSUE = 4;
const MAX_RULE_ISSUES = 4;

/**
 * Plan the work from the mold (spec story 17): first the app's shape (deliveries, approvals, money, time
 * zones, the packing-style scheduled jobs), then the rules in groups, in the mold's order. Deterministic: the
 * same mold plans the same issues, so a retried stage opens none twice.
 */
export function planIssues(mold: Mold): PlannedIssue[] {
  const issues: PlannedIssue[] = [
    {
      title: "App shape: deliveries, approvals, money and time zones",
      rules: [],
      body: [
        "Write `src/product.ts` so the app receives each kind of delivery below and answers it, on the runtime in `runtime/`.",
        "",
        "Deliveries the app receives:",
        ...mold.delivery_kinds.map((d) => `- \`${d.kind}\` (${d.payload_fields.join(", ") || "no fields"}): ${d.description}`),
        "",
        `Approval: ${mold.approval.rule} Limit: ${mold.approval.limit_minor === null ? "none given" : `${mold.approval.limit_minor} minor units (${mold.approval.currency})`}.`,
        `Money: integer minor units (${mold.money.currency}) end to end. ${mold.money.note}`,
        mold.time_zones.length ? `Time zones: ${mold.time_zones.map((z) => `${z.subject} in ${z.tz}`).join("; ")}.` : "Time zones: none stated.",
        "",
        "Also handle `approvalDecided` and `event` (for example a refund settling) the way the mold says. Add tests for the handlers.",
      ].join("\n"),
    },
  ];
  const perIssue = Math.max(RULES_PER_ISSUE, Math.ceil(mold.rules.length / MAX_RULE_ISSUES));
  for (let i = 0; i < mold.rules.length; i += perIssue) {
    const group = mold.rules.slice(i, i + perIssue);
    const ids = group.map((r) => r.id);
    issues.push({
      title: `Rules ${ids[0]}${ids.length > 1 ? `–${ids[ids.length - 1]}` : ""}: ${group.map((r) => r.title).join(", ").slice(0, 80)}`,
      rules: ids,
      body: [
        "Implement these rules from the mold, each with a test that names it:",
        "",
        ...group.map((r) => `- **${r.id} ${r.title}**: ${r.statement}${r.source.kind === "default" ? " (a DEFAULT: the harness chose it where nobody answered)" : ""}`),
      ].join("\n"),
    });
  }
  return issues;
}
