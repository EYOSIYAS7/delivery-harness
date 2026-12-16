import { z } from "zod";
import { errorMessage } from "../errors.js";
import type { Policy } from "../reference-desk/policy.js";

/**
 * The settings a change order may move (ADR 0003). Anything else in the text is outside what the
 * desk can change, and the change order fails clearly rather than being half applied.
 */
export interface PolicyChange {
  fullRefundWindowsByDelivery?: Policy["fullRefundWindowsByDelivery"];
  fullRefundWindowDays?: number;
  lateCreditBonusPercent?: number;
  approvalLimitCents?: number;
}

/** Turns a change order's text into policy settings. Never writes code: settings only. */
export interface PolicyReader {
  readonly name: string;
  read(text: string, virtualNow: string): Promise<PolicyChange>;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function isoDay(monthName: string, day: string, year: number): string | undefined {
  const m = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
  const d = Number(day);
  if (m < 0 || !Number.isInteger(d) || d < 1 || d > 31) return undefined;
  return `${year}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * The pattern reader: reads the settings from plain wording ("delivered from November 15 to December 31
 * get 45 days", "a 10% bonus", "the approval limit drops to $150"). Deterministic, so the same text always
 * gives the same policy; a model is only asked when this finds nothing.
 */
export const patternPolicyReader: PolicyReader = {
  name: "patterns",
  async read(text, virtualNow) {
    const change: PolicyChange = {};
    const year = Number(virtualNow.slice(0, 4)) || new Date().getUTCFullYear();
    const month = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

    const range = new RegExp(
      `${month}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*\\d{4})?\\s*(?:to|through|until|and|-|–|—)\\s*${month}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*\\d{4})?[^.]*?(\\d{1,3})\\s*days`,
      "i",
    ).exec(text);
    if (range) {
      const [, m1, d1, m2, d2, days] = range;
      const from = isoDay(m1!, d1!, year);
      let to = isoDay(m2!, d2!, year);
      if (from && to && to < from) to = isoDay(m2!, d2!, year + 1);
      if (from && to) change.fullRefundWindowsByDelivery = [{ deliveredFrom: from, deliveredTo: to, days: Number(days) }];
    }
    const others = /other(?:\s+\w+)?\s+(?:orders|deliveries)\s+(?:keep|get|stay at|remain at)\s+(\d{1,3})/i.exec(text);
    if (others) change.fullRefundWindowDays = Number(others[1]);
    else {
      const plain = /full[- ]refund window\s+(?:is now|becomes|goes to|changes to|of)\s+(\d{1,3})\s*days/i.exec(text);
      if (plain) change.fullRefundWindowDays = Number(plain[1]);
    }
    const bonus = /(\d{1,3}(?:\.\d+)?)\s*%\s*(?:bonus|extra|more)/i.exec(text);
    if (bonus) change.lateCreditBonusPercent = Number(bonus[1]);
    const limit = /approval limit[^$\d.]*\$\s?([\d,]+(?:\.\d{1,2})?)/i.exec(text) ?? /\$\s?([\d,]+(?:\.\d{1,2})?)[^.]*approval limit/i.exec(text);
    if (limit) change.approvalLimitCents = Math.round(Number(limit[1]!.replaceAll(",", "")) * 100);

    if (Object.keys(change).length === 0) throw new Error("no policy setting recognised in the change text");
    return change;
  },
};

const modelChangeSchema = z.object({
  full_refund_windows_by_delivery: z.array(z.object({ delivered_from: z.string(), delivered_to: z.string(), days: z.number() })).nullable(),
  full_refund_window_days: z.number().nullable(),
  late_credit_bonus_percent: z.number().nullable(),
  approval_limit_dollars: z.number().nullable(),
  unsupported: z.array(z.string()),
});

const SYSTEM_PROMPT = `You turn a shop owner's returns-policy change into settings. Reply with one JSON object and nothing else:
{"full_refund_windows_by_delivery": [{"delivered_from": "YYYY-MM-DD", "delivered_to": "YYYY-MM-DD", "days": number}] | null,
 "full_refund_window_days": number | null, "late_credit_bonus_percent": number | null, "approval_limit_dollars": number | null,
 "unsupported": [string]}
Use null for a setting the text does not change. Put in "unsupported" each change the text asks for that none of these settings can express.`;

/** A model policy reader over an OpenAI-compatible chat API (NVIDIA's by default), for wording the patterns miss. */
export function modelPolicyReader(options: { apiKey: string; baseUrl?: string; model?: string; fetch?: typeof fetch }): PolicyReader {
  const baseUrl = (options.baseUrl ?? "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");
  const model = options.model ?? "nvidia/nemotron-3.5-super-vl-120b-a12b";
  const doFetch = options.fetch ?? fetch;
  return {
    name: model,
    async read(text, virtualNow) {
      const response = await doFetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 800,
          chat_template_kwargs: { enable_thinking: false },
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: `Today is ${virtualNow.slice(0, 10)}.\n\nChange:\n${text}` },
          ],
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`the model answered HTTP ${response.status}`);
      const body = (await response.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
      const json = /\{[\s\S]*\}/.exec(body.choices?.[0]?.message?.content ?? "")?.[0];
      if (!json) throw new Error("the model gave no JSON settings");
      const r = modelChangeSchema.parse(JSON.parse(json));
      if (r.unsupported.length > 0) throw new Error(`the change asks for something the policy settings cannot express: ${r.unsupported.join("; ")}`);
      const change: PolicyChange = {};
      if (r.full_refund_windows_by_delivery?.length) {
        change.fullRefundWindowsByDelivery = r.full_refund_windows_by_delivery.map((w) => ({ deliveredFrom: w.delivered_from, deliveredTo: w.delivered_to, days: w.days }));
      }
      if (r.full_refund_window_days !== null) change.fullRefundWindowDays = r.full_refund_window_days;
      if (r.late_credit_bonus_percent !== null) change.lateCreditBonusPercent = r.late_credit_bonus_percent;
      if (r.approval_limit_dollars !== null) change.approvalLimitCents = Math.round(r.approval_limit_dollars * 100);
      if (Object.keys(change).length === 0) throw new Error("the model found no policy setting in the change text");
      return change;
    },
  };
}

/** Try readers in order; the first that answers wins. */
export function policyReaderChain(readers: PolicyReader[]): PolicyReader {
  return {
    name: readers.map((r) => r.name).join(" → "),
    async read(text, virtualNow) {
      const problems: string[] = [];
      for (const reader of readers) {
        try {
          return await reader.read(text, virtualNow);
        } catch (err) {
          problems.push(`${reader.name}: ${errorMessage(err)}`);
        }
      }
      throw new Error(problems.join("; "));
    },
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Code's check on the settings: each in a sane range, the dates real days in order. Answers what is wrong, or null. */
export function invalidChange(change: PolicyChange): string | null {
  for (const w of change.fullRefundWindowsByDelivery ?? []) {
    if (!DAY.test(w.deliveredFrom) || !DAY.test(w.deliveredTo) || Number.isNaN(Date.parse(w.deliveredFrom)) || Number.isNaN(Date.parse(w.deliveredTo))) {
      return `a delivery date range is not two real days (${w.deliveredFrom} to ${w.deliveredTo})`;
    }
    if (w.deliveredTo < w.deliveredFrom) return `a delivery date range ends before it starts (${w.deliveredFrom} to ${w.deliveredTo})`;
    if (!Number.isInteger(w.days) || w.days < 1 || w.days > 365) return `a full-refund window of ${w.days} days is out of range`;
  }
  if (change.fullRefundWindowDays !== undefined && (!Number.isInteger(change.fullRefundWindowDays) || change.fullRefundWindowDays < 1 || change.fullRefundWindowDays > 365)) {
    return `a full-refund window of ${change.fullRefundWindowDays} days is out of range`;
  }
  if (change.lateCreditBonusPercent !== undefined && (change.lateCreditBonusPercent < 0 || change.lateCreditBonusPercent > 100)) {
    return `a late-credit bonus of ${change.lateCreditBonusPercent}% is out of range`;
  }
  if (change.approvalLimitCents !== undefined && (!Number.isInteger(change.approvalLimitCents) || change.approvalLimitCents < 0 || change.approvalLimitCents > 10_000_000)) {
    return `an approval limit of ${change.approvalLimitCents} cents is out of range`;
  }
  return null;
}

/** The new policy: the latest one with the change applied, in force from the change order's `virtual_now`. */
export function applyChange(base: Policy, change: PolicyChange, version: string, effectiveFrom: string): Policy {
  return {
    ...base,
    version,
    effectiveFrom,
    ...(change.fullRefundWindowsByDelivery ? { fullRefundWindowsByDelivery: change.fullRefundWindowsByDelivery } : {}),
    ...(change.fullRefundWindowDays !== undefined ? { fullRefundWindowDays: change.fullRefundWindowDays } : {}),
    ...(change.lateCreditBonusPercent !== undefined ? { lateCreditBonusPercent: change.lateCreditBonusPercent } : {}),
    ...(change.approvalLimitCents !== undefined ? { approvalLimitCents: change.approvalLimitCents } : {}),
  };
}
