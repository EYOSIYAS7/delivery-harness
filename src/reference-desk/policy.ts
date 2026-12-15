/**
 * A Halden Trail policy is data tagged with the virtual time it took effect (ADR 0003).
 * A change order produces a new Policy value; the decision code does not change.
 */
export interface Policy {
  version: string;
  /** Virtual time from which tickets opened follow this policy (ISO 8601). */
  effectiveFrom: string;
  /** Time zone in which a `virtual_now` is turned into a calendar day for day counting. */
  timeZone: string;
  /** R1: last day (day 0 = delivery day) of the full-refund window, unless a delivery range below applies. */
  fullRefundWindowDays: number;
  /** R1 overrides by delivery date (inclusive range, YYYY-MM-DD). The first match wins. */
  fullRefundWindowsByDelivery: Array<{ deliveredFrom: string; deliveredTo: string; days: number }>;
  /** R2: last day an unused item may still be returned for credit or an exchange. */
  lateReturnUntilDay: number;
  /** R3: years from delivery a defect is covered. */
  defectCoverageYears: number;
  /** R5: label fee deducted once per return when the return is not Halden Trail's error. */
  labelFeeCents: number;
  /** R7: deduction on an item returned without parts it was sold with. */
  incompleteReturnDeductionPercent: number;
  /** R2 store credit bonus, applied after the label fee. */
  lateCreditBonusPercent: number;
  /** R10: a single refund or credit above this waits for approval; exactly this does not. */
  approvalLimitCents: number;
  /** R11: more than this many returns by the customer in the last 90 days goes to a person. */
  maxReturnsIn90Days: number;
}

/** Halden Trail's returns policy, version 1 (the brief). In force from the start of the world. The shop runs on US Eastern time. */
export const POLICY_V1: Policy = {
  version: "v1",
  effectiveFrom: "1970-01-01T00:00:00Z",
  timeZone: "America/New_York",
  fullRefundWindowDays: 30,
  fullRefundWindowsByDelivery: [],
  lateReturnUntilDay: 60,
  defectCoverageYears: 1,
  labelFeeCents: 800,
  incompleteReturnDeductionPercent: 15,
  lateCreditBonusPercent: 0,
  approvalLimitCents: 25000,
  maxReturnsIn90Days: 3,
};

/**
 * The governing policy (ADR 0003): the latest policy in force when the ticket was opened.
 * The caller keeps it for the ticket's whole life, approvals included.
 */
export function governingPolicy(policies: readonly Policy[], ticketOpenedAt: string): Policy {
  const opened = Date.parse(ticketOpenedAt);
  if (Number.isNaN(opened)) throw new RangeError(`not a time: ${ticketOpenedAt}`);
  let chosen: Policy | undefined;
  for (const policy of policies) {
    const from = Date.parse(policy.effectiveFrom);
    if (from <= opened && (!chosen || from > Date.parse(chosen.effectiveFrom))) chosen = policy;
  }
  if (!chosen) throw new Error(`no policy was in force at ${ticketOpenedAt}`);
  return chosen;
}
