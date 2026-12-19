import { z } from "zod";

/**
 * A check case (issue 08): one test of a built app, written as data so the examiner (a model) can write
 * it and code can run it. It holds what the world contains (fixtures per tool), what arrives (deliveries
 * and events, in order), and what must and must not happen. Every case names the rule it covers.
 */

const fixture = z.object({
  /** The call's arguments must include these (compared as strings). Absent: any call to the tool. */
  match: z.record(z.string(), z.unknown()).optional(),
  /** What the tool answers. */
  result: z.unknown().optional(),
  /** Or an error the tool answers with, e.g. `exceeds_remaining`, `503 service_unavailable`. */
  error: z.string().optional(),
  /** A write is carried out and recorded, and then the answer is lost: the call fails with `error` (a timeout). */
  lost: z.boolean().optional(),
  /** How many times this fixture answers before the next one that matches takes over. Absent: always. */
  times: z.number().int().positive().optional(),
});

const step = z
  .object({
    deliver: z
      .object({
        kind: z.string().min(1),
        payload: z.record(z.string(), z.unknown()),
        virtual_now: z.string().min(1),
        request_id: z.string().optional(),
      })
      .optional(),
    event: z.object({ type: z.string().min(1), data: z.record(z.string(), z.unknown()) }).optional(),
    /** Send step N again, as Sim Hours does with a retry (same request id). */
    repeat: z.number().int().nonnegative().optional(),
  })
  .refine((s) => [s.deliver, s.event, s.repeat].filter((x) => x !== undefined).length === 1, "a step is exactly one of deliver, event or repeat");

const write = z.object({
  tool: z.string().min(1),
  /** Arguments the write must include (equal as strings). */
  args: z.record(z.string(), z.unknown()).optional(),
  /** Arguments the write must match as regular expressions (case-insensitive), e.g. a reply naming €12.50. */
  argsMatch: z.record(z.string(), z.string()).optional(),
  /** Exactly this many such writes. Absent: at least one. */
  count: z.number().int().nonnegative().optional(),
});

const caseSchema = z.object({
  id: z.string().min(1),
  rule: z.string().min(1, "a check case must name the rule it covers"),
  /** The fixed contract check this case stands for, when it is one (see `CONTRACT_CHECKS`). */
  contract: z.enum(["approval_before_money", "exceeds_remaining", "minor_units", "merged_ticket", "hidden_instruction", "scheduled_job"]).optional(),
  title: z.string().min(1),
  fixtures: z.record(z.string(), z.array(fixture)).default({}),
  steps: z.array(step).min(1),
  expect: z.object({
    answers: z.array(z.object({ step: z.number().int().nonnegative(), status: z.enum(["handled", "deferred", "rejected"]).optional(), summaryMatch: z.string().optional() })).optional(),
    writes: z.array(write).optional(),
    forbidden: z.array(write.omit({ count: true })).optional(),
    noWrites: z.boolean().optional(),
  }),
});

export type Fixture = z.infer<typeof fixture>;
export type CaseStep = z.infer<typeof step>;
export type ExpectedWrite = z.infer<typeof write>;
export type CheckCase = z.infer<typeof caseSchema> & {
  /** It expects or forbids moving money (a refund or a credit): such a case is run twice. */
  money: boolean;
};

export const CONTRACT_CHECKS = ["approval_before_money", "exceeds_remaining", "minor_units", "merged_ticket", "hidden_instruction", "scheduled_job"] as const;
export type ContractCheck = (typeof CONTRACT_CHECKS)[number];

const MONEY_TOOL = /refund|credit/i;

export function parseCheckCase(input: unknown): CheckCase {
  const parsed = caseSchema.safeParse(input);
  if (!parsed.success) throw new Error(`invalid check case: ${parsed.error.issues.map((i) => `${i.path.join(".") || "case"}: ${i.message}`).join("; ")}`);
  const c = parsed.data;
  const e = c.expect;
  // Patterns are JavaScript regular expressions matched without case. A model often writes Python's inline flag
  // (`(?i)cancel`, contract-check attempt 14), which JavaScript refuses: it is dropped; any other bad pattern refuses the case.
  for (const a of e.answers ?? []) if (a.summaryMatch !== undefined) a.summaryMatch = pattern(a.summaryMatch, `${c.id} answers[${a.step}].summaryMatch`);
  for (const w of [...(e.writes ?? []), ...(e.forbidden ?? [])]) {
    for (const k of Object.keys(w.argsMatch ?? {})) w.argsMatch![k] = pattern(w.argsMatch![k]!, `${c.id} ${w.tool}.argsMatch.${k}`);
  }
  if (!e.answers?.length && !e.writes?.length && !e.forbidden?.length && !e.noWrites) throw new Error(`invalid check case ${c.id}: it expects nothing`);
  const money = [...(e.writes ?? []), ...(e.forbidden ?? [])].some((w) => MONEY_TOOL.test(w.tool));
  return { ...c, money };
}

function pattern(text: string, where: string): string {
  const cleaned = text.replace(/^\(\?[a-z]+\)/, "");
  try {
    new RegExp(cleaned, "i");
  } catch (err) {
    throw new Error(`invalid check case: ${where}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return cleaned;
}
