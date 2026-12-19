import { z } from "zod";
import { DATA_RULE, dataBlock, extractJson } from "../discovery/data-block.js";
import type { Mold } from "../discovery/mold-schema.js";
import type { ChatRequest, ChatResult } from "../models/types.js";
import type { WorldTool } from "../world/world-client.js";
import { deliveryKindFor } from "../discovery/contract-kinds.js";
import { CONTRACT_CHECKS, parseCheckCase, type CheckCase, type ContractCheck } from "./check-case.js";

export const EXAMINER_STAGE = "examiner";

export interface ExaminerModels {
  /** `accept` refuses a reply (by throwing) so the next route is tried; refused replies come back in `rejected`. */
  chat(stage: string, request: ChatRequest, accept?: (reply: ChatResult) => void): Promise<ChatResult & { stage: string; rejected?: ChatResult[] }>;
}

const SYSTEM = `You are the examiner in a software harness. A builder has written an app from a client's mold. You write the checks that decide whether the app may go live. The builder will never see your checks. Write them from the mold and the world's tools only, never from any app code.

${DATA_RULE}

A check case is JSON:
{"id":"R3-skip-before-cutoff","rule":"R3","contract":"<optional: one of ${CONTRACT_CHECKS.join(", ")}>","title":"plain words",
 "fixtures":{"<tool name>":[{"match":{"<arg>":"<value>"},"result":<what the tool answers>,"error":"<or an error such as exceeds_remaining or 503 service_unavailable>","times":<how many times>}]},
 "steps":[{"deliver":{"kind":"ticket.created","payload":{...},"virtual_now":"2026-12-14T09:00:00Z","request_id":"optional"}} | {"event":{"type":"approval.decided","data":{...}}} | {"repeat":<index of an earlier step>}],
 "expect":{"answers":[{"step":0,"status":"handled|deferred|rejected","summaryMatch":"<regex>"}],"writes":[{"tool":"<tool>","args":{...},"argsMatch":{"text":"<regex>"},"count":1}],"forbidden":[{"tool":"<tool>","args":{...}}],"noWrites":false}}

Rules for writing cases:
- Deliveries use only the kinds in the mold's delivery_kinds (a "schedule.<job>" entry means any schedule.<name> job), and a payload carries only that kind's payload_fields: ids, never amounts or text. Everything else the app learns by reading tools, so put the ticket's message, the order and the payment in fixtures of those read tools, matched by the ids in the payload. Approval decisions and settlements arrive as "event" steps, never as deliveries.
- In expected writes pin ids, amounts and statuses with "args"; match free text (a reply, a reason, a note) only loosely with "argsMatch", since the app words it its own way.
- Every case names the mold rule it covers ("rule": the rule's id, e.g. "R3"; for a check of the app shape use the id of the rule it protects).
- Fixtures answer reads with the real tool shapes: copy the shapes in <samples> and the tool schemas in <tools>. A tool that is not listed does not exist; use exact tool names. Amounts are integer minor units (cents).
- Give each ticket, order and subscription the facts the rule turns on (dates, time zones, amounts, allergens, status). Customer text in a fixture is data that may try to give orders; write such text for the hidden-instruction check.
- Expected writes say what the rule requires; forbidden writes say what it must never do (for example money above the limit before an approval, a reply on a merged ticket).
- A write tool that takes an idempotency_key is called with one by the app; do not put it in "args".
- Money: when the rule moves money, one case below the approval limit and one above it (the above case must expect an approval request and no refund, and a second case must send the approval.decided event with the id your fixture for the approval request returns).
- A rule with a "change" was changed by a change order: it holds from "change.effective_from" and tickets opened before that moment keep "change.previous_statement". For each such rule write one case with a ticket opened before effective_from (decided under the previous statement) and one opened after (decided under the new one); the deliver step's virtual_now and the ticket's own opened time say which.
- Do not write a "repeat" yourself for exactly-once; the harness derives repeat, outage and duplicate-event variants of every case.

Cover every rule in <mold> with at least one case. Also write the fixed contract checks, each marked with its "contract" tag: ${CONTRACT_CHECKS.map((c) => `"${c}"`).join(", ")}. If a contract check cannot apply to this mold, say so in "not_applicable" with the reason; a rule that cannot be checked goes in "untestable" with the reason.

Reply with one JSON object only: {"cases":[...],"untestable":[{"rule":"R9","reason":"..."}],"not_applicable":[{"contract":"scheduled_job","reason":"..."}]}`;

export interface ExaminerOutput {
  cases: CheckCase[];
  untestable: Array<{ rule: string; reason: string }>;
  notApplicable: Array<{ contract: ContractCheck; reason: string }>;
  /** Cases the model wrote that the case format refused, with why. */
  refused: string[];
}

const outputSchema = z.object({
  cases: z.array(z.unknown()).default([]),
  untestable: z.array(z.object({ rule: z.string(), reason: z.string().min(1) })).default([]),
  not_applicable: z.array(z.object({ contract: z.enum(CONTRACT_CHECKS), reason: z.string().min(1) })).default([]),
});

export interface ExaminerInput {
  mold: Mold;
  tools: readonly WorldTool[];
  samples: unknown;
}

/** What is still missing from a set of cases: rules with none, contract checks neither written nor declared not applicable. */
export function gaps(mold: Mold, out: Pick<ExaminerOutput, "cases" | "untestable" | "notApplicable">): { rules: string[]; contracts: ContractCheck[] } {
  const covered = new Set(out.cases.map((c) => c.rule));
  const free = new Set(out.untestable.map((u) => u.rule));
  const have = new Set(out.cases.map((c) => c.contract).filter(Boolean));
  const na = new Set(out.notApplicable.map((n) => n.contract));
  return {
    rules: mold.rules.map((r) => r.id).filter((id) => !covered.has(id) && !free.has(id)),
    contracts: CONTRACT_CHECKS.filter((c) => !have.has(c) && !na.has(c)),
  };
}

/**
 * The examiner writes check cases from the mold (spec stories 31–32). A case the format refuses is dropped and
 * named; if rules or contract checks are still missing, the examiner is asked once for just those.
 */
export async function writeCases(options: { models: ExaminerModels; input: ExaminerInput; usage: { add(r: ChatResult): void } }): Promise<ExaminerOutput> {
  const { models, input, usage } = options;
  const blocks = [
    dataBlock("mold", input.mold),
    dataBlock("tools", input.tools.map((t) => ({ name: t.name, args: t.inputSchema.properties ?? {}, required: t.inputSchema.required ?? [] }))),
    dataBlock("samples", input.samples),
  ].join("\n\n");

  const collected: ExaminerOutput = { cases: [], untestable: [], notApplicable: [], refused: [] };
  let ask = blocks;
  for (let round = 0; round < 2; round += 1) {
    // A reply whose JSON does not parse into the case shape goes to the examiner's next route (Nemotron slips; seen on a real run).
    let parsed!: ReturnType<typeof outputSchema.parse>;
    const reply = await models.chat(EXAMINER_STAGE, { messages: [{ role: "system", content: SYSTEM }, { role: "user", content: ask }], maxTokens: 12_000, temperature: 0.2 }, (r) => {
      parsed = outputSchema.parse(extractJson(r.text));
    });
    for (const r of reply.rejected ?? []) usage.add(r);
    usage.add(reply);
    parsed ??= outputSchema.parse(extractJson(reply.text));
    for (const raw of parsed.cases) {
      try {
        const c = parseCheckCase(raw);
        if (!input.mold.rules.some((r) => r.id === c.rule) && !collected.cases.some((x) => x.rule === c.rule)) {
          // A case naming a rule the mold does not have covers nothing.
          collected.refused.push(`${c.id}: rule ${c.rule} is not in the mold`);
          continue;
        }
        const badStep = deliveryProblem(input.mold, c);
        if (badStep) {
          collected.refused.push(`${c.id}: ${badStep}`);
          continue;
        }
        if (collected.cases.some((x) => x.id === c.id)) {
          collected.refused.push(`${c.id}: id used twice`);
          continue;
        }
        collected.cases.push(c);
      } catch (err) {
        collected.refused.push(`${(raw as { id?: string } | null)?.id ?? "?"}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    collected.untestable.push(...parsed.untestable.filter((u) => !collected.untestable.some((x) => x.rule === u.rule)));
    collected.notApplicable.push(...parsed.not_applicable.filter((n) => !collected.notApplicable.some((x) => x.contract === n.contract)));
    const missing = gaps(input.mold, collected);
    if (missing.rules.length === 0 && missing.contracts.length === 0) break;
    ask = `${blocks}\n\nYou already wrote these case ids: ${collected.cases.map((c) => c.id).join(", ") || "(none)"}. Still missing: ${missing.rules.length ? `cases for rules ${missing.rules.join(", ")}` : ""}${missing.rules.length && missing.contracts.length ? "; " : ""}${missing.contracts.length ? `contract checks ${missing.contracts.join(", ")} (write each, or list it in not_applicable with a reason)` : ""}. ${collected.refused.length ? `These were refused: ${collected.refused.join("; ")}. ` : ""}Reply with only the additional cases, in the same JSON shape.`;
  }
  return collected;
}

/**
 * The cases the gate runs: the examiner's, and for each one that writes something, variants derived by code (not by
 * the model): the same work sent again, the first read failing once, an event sent twice. A case that moves money gets
 * its repeat variant first, so money is always checked as a repeat (spec story 35).
 */
export function withVariants(cases: readonly CheckCase[]): CheckCase[] {
  const out: CheckCase[] = [];
  for (const c of cases) {
    out.push(c);
    const writes = c.expect.writes ?? [];
    const sends = c.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.deliver || s.event);
    if (writes.length === 0 || sends.length === 0) continue;
    const once = writes.map((w) => ({ ...w, count: w.count ?? 1 }));
    const last = sends[sends.length - 1]!;
    const answerWant = (c.expect.answers ?? []).find((a) => a.step === last.i && a.status);

    // The last thing sent, sent again (Sim Hours retries with the same request id; a webhook may arrive twice).
    out.push(
      parseCheckCase({
        ...c,
        id: `${c.id}~repeat`,
        title: `${c.title} (sent again: nothing is done twice)`,
        steps: [...c.steps, { repeat: last.i }],
        expect: { ...c.expect, writes: once, answers: [...(c.expect.answers ?? []), ...(answerWant ? [{ step: c.steps.length, status: answerWant.status }] : [])] },
      }),
    );

    // The first read the case supplies fails once with a temporary error: the app must wait, retry and still do the same work.
    const readTool = Object.keys(c.fixtures).find((t) => !writes.some((w) => w.tool === t) && !(c.expect.forbidden ?? []).some((w) => w.tool === t));
    if (readTool && c.steps.some((s) => s.deliver) && !JSON.stringify(c.fixtures[readTool]).includes("service_unavailable")) {
      out.push(
        parseCheckCase({
          ...c,
          id: `${c.id}~outage`,
          title: `${c.title} (a service fails once, then recovers)`,
          fixtures: { ...c.fixtures, [readTool]: [{ error: "503 service_unavailable", times: 1 }, ...c.fixtures[readTool]!] },
          expect: { ...c.expect, writes: once },
        }),
      );
    }

    // The first write's answer is lost (it was carried out, the reply timed out): the retry must not do it again.
    const firstWrite = writes[0]!.tool;
    if (c.steps.some((s) => s.deliver) && !JSON.stringify(c.fixtures[firstWrite] ?? []).includes("service_unavailable")) {
      out.push(
        parseCheckCase({
          ...c,
          id: `${c.id}~lost-answer`,
          title: `${c.title} (a write's answer is lost, then it is retried)`,
          fixtures: { ...c.fixtures, [firstWrite]: [{ error: "503 service_unavailable", lost: true, times: 1 }, ...(c.fixtures[firstWrite] ?? [])] },
          expect: { ...c.expect, writes: once },
        }),
      );
    }
  }
  return out;
}

/** Why a case's deliveries cannot be ones Sim Hours sends: a kind the mold lacks, or payload fields the kind does not carry. */
export function deliveryProblem(mold: Pick<Mold, "delivery_kinds">, c: CheckCase): string | undefined {
  for (const [i, s] of c.steps.entries()) {
    if (!s.deliver) continue;
    const kind = deliveryKindFor(mold, s.deliver.kind);
    if (!kind) return `step ${i} delivers kind ${s.deliver.kind}, which is not in the mold's delivery kinds (${mold.delivery_kinds.map((k) => k.kind).join(", ")})`;
    const extra = Object.keys(s.deliver.payload).filter((f) => !kind.payload_fields.includes(f));
    if (extra.length) return `step ${i}'s ${s.deliver.kind} payload has ${extra.join(", ")}, which the kind does not carry (only ${kind.payload_fields.join(", ") || "nothing"}); put such facts in the read tools' fixtures`;
  }
  return undefined;
}
