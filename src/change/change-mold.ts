import { z } from "zod";
import { DATA_RULE, dataBlock, extractJson } from "../discovery/data-block.js";
import { exchangesOf, answerText } from "../discovery/discover-stage.js";
import { DISCOVERY_STAGE, Usage, type DiscoveryModels } from "../discovery/model-calls.js";
import { finishMold, moldProblems, moldSchema, nextMoldVersion, renderMold, type Exchange, type Mold, type MoldBody } from "../discovery/mold-schema.js";
import { conversationBlock } from "../discovery/planner.js";
import { errorMessage } from "../errors.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";

/** Follow-up questions a change order may put to a person: the change is small, so the budget is too. */
const MAX_FOLLOW_UPS = 2;

const DECIDE_SYSTEM = `You read a change order for a software app that a harness built for a client. The app follows a mold of rules. You decide whether the change can be made as a change to those rules, and whether anything it leaves open needs one follow-up question to a person who already took part in the earlier conversation.

${DATA_RULE}

- "inexpressible": a plain reason when the change is not a change to the rules in <mold> (for example it asks for a new kind of service, a different client, or something no rule could say). Otherwise null.
- "ask": at most one question to one person named in <people>, only when the change text leaves a number, a date, a time zone, a boundary (inclusive or exclusive) or who it applies to genuinely open. Otherwise null. Never ask what the change text or the mold already says.

Reply with one JSON object only: {"inexpressible":null,"ask":{"person":"<id from people>","question":"<one short question>"}}`;

const MOLD_SYSTEM = `You update a mold: the rules a software app must follow. A builder edits the app from your updated mold and a separate examiner writes new checks from it, so state every changed rule exactly.

${DATA_RULE}

Rules for the update:
- Start from <mold>. Keep every rule the change does not touch exactly as it is, including its source. Do not remove a rule unless the change order says to.
- A rule the change alters or adds carries "change": {"order_id": "<the change order id>", "effective_from": "<the change order's virtual time, exactly as given>", "previous_statement": "<the old statement, or null for a new rule>"}. Its "statement" is the new rule, stated exactly. Tickets opened before effective_from keep the previous statement.
- A changed rule rests on something: the change order itself is "brief"; an answer to a follow-up in <conversation> cites the person and question number; if the change leaves a detail open and nobody answered, choose the narrowest reading and mark that part "default" with the reason.
- If the change moves the approval limit, a time zone, a channel or a delivery kind, change those fields too.
- Use tool names only as they appear in <mold>.

Reply with one JSON object only, in the same shape as <mold> (summary, delivery_kinds, channels, approval, time_zones, money, rules), without the fields version, client, product_id, order_id, run_id, virtual_now, tools, conversation or counts.`;

const decisionSchema = z.object({
  inexpressible: z.string().nullable().default(null),
  ask: z.object({ person: z.string().min(1), question: z.string().min(1).max(500) }).nullable().default(null),
});

/** The newest mold of a product, as `mold.json` holds it. */
export function latestMold(ctx: StageContext): Mold | undefined {
  const version = ctx.records.moldVersions(ctx.order.productId).at(-1);
  return version ? (ctx.records.readMoldJson(ctx.order.productId, version) as Mold) : undefined;
}

/** What a change order did to a mold, in code: the rules whose statement differs from the old mold or that are new. */
export function changedRuleIds(before: MoldBody, after: MoldBody): string[] {
  const old = new Map(before.rules.map((r) => [r.id, r.statement]));
  return after.rules.filter((r) => old.get(r.id) !== r.statement).map((r) => r.id);
}

/**
 * Problems with an updated mold that the schema cannot see: every changed or new rule says it was changed, by this order,
 * from this order's time, with what it replaced; no rule that did not change claims it did; no rule vanished.
 */
export function changeProblems(before: MoldBody, after: MoldBody, orderId: string, effectiveFrom: string): string[] {
  const problems: string[] = [];
  const old = new Map(before.rules.map((r) => [r.id, r.statement]));
  const changed = new Set(changedRuleIds(before, after));
  for (const id of old.keys()) if (!after.rules.some((r) => r.id === id)) problems.push(`rule ${id} was removed, which the change order must say in so many words; keep it`);
  for (const r of after.rules) {
    if (changed.has(r.id)) {
      if (!r.change) problems.push(`rule ${r.id} changed but has no "change" (order_id, effective_from, previous_statement)`);
      else {
        if (r.change.order_id !== orderId) problems.push(`rule ${r.id}: change.order_id must be ${orderId}`);
        if (r.change.effective_from !== effectiveFrom) problems.push(`rule ${r.id}: change.effective_from must be exactly ${effectiveFrom}`);
        if ((r.change.previous_statement ?? null) !== (old.get(r.id) ?? null)) problems.push(`rule ${r.id}: change.previous_statement must be the old statement${old.has(r.id) ? "" : " (null: it is a new rule)"}`);
      }
    } else if (r.change) problems.push(`rule ${r.id} did not change but claims a change`);
  }
  if (changed.size === 0) problems.push("no rule changed: the mold must differ from the old one by what the change order asks");
  return problems;
}

export interface ChangeMoldOptions {
  models: DiscoveryModels | undefined;
  retryDelayMs?: number;
}

/**
 * Stage one of a change order on a built product (spec story 42): decide from the change text whether it is a change to
 * the mold's rules; ask one follow-up of a person from the earlier conversation if it leaves something open (logged like
 * discovery, numbered after the earlier questions); write the next mold version with each changed rule marked.
 */
export function changeMoldStage(options: ChangeMoldOptions): Stage {
  return {
    name: "change-mold",
    state: "building",
    async run(ctx: StageContext): Promise<StageResult> {
      const { order, records, world } = ctx;
      const models = options.models;
      if (!models) return { outcome: "failed", note: "The change has no model route to read it with (no key is set for the discovery stage). The live version is unchanged." };
      const old = latestMold(ctx);
      if (!old) return { outcome: "failed", note: `The change found no mold for ${order.productId}. The live version is unchanged.` };
      const usage = new Usage();
      const version = nextMoldVersion(old.version);
      const prior = exchangesOf(records.readConversation(old.run_id, old.order_id));
      const people = [...new Set(prior.map((e) => e.person))];

      const lines = records.readConversation(order.runId, order.orderId);
      const exchanges: Exchange[] = [...prior, ...exchangesOf(lines).map((e) => ({ ...e, number: e.number }))].filter((e, i, all) => all.findIndex((x) => x.number === e.number) === i);
      let number = Math.max(0, ...exchanges.map((e) => e.number));
      const mold = dataBlock("mold", stripFacts(old));
      const change = dataBlock("change_order", { order_id: order.orderId, text: order.requestText, virtual_now: order.virtualNow });

      // 1. Is it a change to the rules, and is anything open?
      if (!lines.some((l) => l.type === "question")) {
        let decision: z.infer<typeof decisionSchema>;
        try {
          const reply = await models.chat(DISCOVERY_STAGE, { messages: [{ role: "system", content: DECIDE_SYSTEM }, { role: "user", content: [mold, change, dataBlock("people", people)].join("\n\n") }], maxTokens: 1500, temperature: 0.1 });
          usage.add(reply);
          decision = decisionSchema.parse(extractJson(reply.text));
        } catch (err) {
          return failed(`The change order could not be read (${errorMessage(err)}). The live version is unchanged.`, usage);
        }
        if (decision.inexpressible) return failed(`The change cannot be made as a change to the rules: ${decision.inexpressible}. The live version is unchanged.`, usage);
        if (decision.ask && people.includes(decision.ask.person)) {
          const { person, question } = decision.ask;
          number += 1;
          const base = { order_id: order.orderId, question_id: `q${number}`, persona_id: person, number, topic: "change follow-up" };
          for (let attempt = 1; attempt <= MAX_FOLLOW_UPS; attempt += 1) {
            if (ctx.stopping()) throw new StoppedError();
            records.appendConversation(order.runId, order.orderId, { type: "question", at: new Date().toISOString(), ...base, question, attempt });
            try {
              const answer = answerText(await world.call("ask_person", { persona_id: person, question }));
              records.appendConversation(order.runId, order.orderId, { type: "answer", at: new Date().toISOString(), ...base, answer });
              exchanges.push({ number, person, topic: "change follow-up", question, answer });
              break;
            } catch (err) {
              records.appendConversation(order.runId, order.orderId, { type: "error", at: new Date().toISOString(), ...base, error: errorMessage(err) });
              if (attempt < MAX_FOLLOW_UPS) await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 500));
            }
          }
        }
      }

      // 2. The next mold version, checked against the schema, the conversation and the change itself.
      const pageIds = [...new Set(old.rules.flatMap((r) => (r.source.kind === "policy_page" && r.source.page_id ? [r.source.page_id] : [])))];
      const user = [mold, change, conversationBlock(exchanges, 1500)].join("\n\n");
      let previous = "";
      let problems: string[] = [];
      let body: MoldBody | undefined;
      for (let attempt = 0; attempt < 2 && !body; attempt += 1) {
        try {
          const reply = await models.chat(DISCOVERY_STAGE, {
            messages: [
              { role: "system", content: MOLD_SYSTEM },
              { role: "user", content: attempt === 0 ? user : `${user}\n\nYour previous mold was refused:\n${problems.map((p) => `- ${p}`).join("\n")}\n\nThe previous mold:\n${previous}\n\nReply with the corrected JSON object.` },
            ],
            maxTokens: 6000,
            temperature: 0.1,
          });
          usage.add(reply);
          previous = reply.text;
          const parsed = moldSchema.safeParse(extractJson(reply.text));
          if (!parsed.success) {
            problems = parsed.error.issues.map((i) => `${i.path.join(".") || "mold"}: ${i.message}`);
            continue;
          }
          problems = [...moldProblems(parsed.data, exchanges, pageIds), ...changeProblems(old, parsed.data, order.orderId, order.virtualNow)];
          if (problems.length === 0) body = parsed.data;
        } catch (err) {
          problems = [errorMessage(err)];
        }
      }
      if (!body) return failed(`The updated mold is invalid after one repair: ${problems.slice(0, 4).join("; ")}. The live version is unchanged.`, usage);

      const next = finishMold(body, {
        version,
        client: old.client,
        product_id: order.productId,
        order_id: order.orderId,
        run_id: order.runId,
        virtual_now: order.virtualNow,
        tools: old.tools,
        conversation: { path: records.relative(records.conversationPath(order.runId, order.orderId)), questions: exchanges.length, answers: exchanges.length },
      });
      const path = records.writeMoldJson(order.productId, version, next);
      records.writeMold(order.productId, version, renderMold(next));
      const changed = changedRuleIds(old, body);
      return {
        outcome: "passed",
        note: `Mold ${version} changes ${changed.length} rules (${changed.join(", ")}), in force from ${order.virtualNow}; ${exchanges.length - prior.length} follow-up questions asked. Written to ${path}.`,
        ...(usage.calls > 0 ? { harness: [...usage.harnesses].join("+"), model: [...usage.models].join("+"), tokens: usage.tokens, costUsd: usage.costUsd } : {}),
      };
    },
  };
}

function stripFacts(m: Mold): MoldBody {
  const { version: _v, client: _c, product_id: _p, order_id: _o, run_id: _r, virtual_now: _n, tools: _t, conversation: _cv, counts: _k, ...body } = m;
  return body;
}

function failed(note: string, usage: Usage): StageResult {
  return { outcome: "failed", note, ...(usage.calls > 0 ? { harness: [...usage.harnesses].join("+"), model: [...usage.models].join("+"), tokens: usage.tokens, costUsd: usage.costUsd } : {}) };
}
