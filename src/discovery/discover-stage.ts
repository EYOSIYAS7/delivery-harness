import type { ConversationLine } from "../records.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";
import { errorMessage } from "../errors.js";
import { chooseSamples, planNext, type Topic } from "./planner.js";
import { readOpening } from "./opening.js";
import { Usage, type DiscoveryModels } from "./model-calls.js";
import { finishMold, MOLD_VERSION, renderMold, type Exchange } from "./mold-schema.js";
import { writeMoldBody } from "./mold-writer.js";

/** The world's cap on `ask_person` calls per order. */
export const QUESTION_CAP = 60;
/** Questions the planner may use; the rest of the cap is kept for retries and follow-ups. */
export const DEFAULT_QUESTION_BUDGET = 45;
const ATTEMPTS_PER_QUESTION = 2;
/** Wait before asking a failed question once more. */
const RETRY_DELAY_MS = 500;
/** Questions that failed one after another before discovery stops asking. */
const MAX_FAILED_IN_A_ROW = 3;

export interface DiscoverOptions {
  /** The model routes (stage `discovery`). Without them discovery cannot run. */
  models: DiscoveryModels | undefined;
  questionBudget?: number;
  retryDelayMs?: number;
  /** Waits before each new try of `view` (default 1, 3, 9 s). */
  viewRetryDelaysMs?: readonly number[];
}

/**
 * Discovery for any client (spec stories 8–15): read the brief, the people, both tool lists, the policy pages
 * and a few practice records; let a model choose each next question and person until its topics are covered or
 * the budget is spent; log every question and answer as it happens; then have a model write the mold, checked
 * against the conversation. On a resume the questions already on file are not asked again.
 */
export function discoverStage(options: DiscoverOptions): Stage {
  const budget = Math.min(options.questionBudget ?? DEFAULT_QUESTION_BUDGET, QUESTION_CAP);
  return {
    name: "discover",
    state: "discovering",
    async run(ctx: StageContext): Promise<StageResult> {
      const { order, records, world } = ctx;
      const models = options.models;
      if (!models) return { outcome: "failed", note: "Discovery has no model route to choose its questions (no key is set for the discovery stage)." };
      const usage = new Usage();
      const conversationPath = records.relative(records.conversationPath(order.runId, order.orderId));

      const opening = await readOpening({
        world,
        records,
        runId: order.runId,
        ...(options.viewRetryDelaysMs ? { viewRetryDelaysMs: options.viewRetryDelaysMs } : {}),
        connectApp: () => ctx.connectWorld({ url: order.world.mcp_url, token: order.world.app_token }),
        chooseSamples: ({ tools, pages, brief }) =>
          chooseSamples({
            models,
            brief,
            tools: tools.filter((t) => !Object.keys(t.inputSchema.properties ?? {}).includes("idempotency_key")).map((t) => ({ name: t.name, args: Object.keys(t.inputSchema.properties ?? {}), required: t.inputSchema.required ?? [] })),
            pages,
            usage,
          }),
      });

      // Questions go only to people the view names; with nobody to ask, discovery stops here and says why.
      if (opening.people.length === 0) {
        return failedResult(`Discovery found nobody to ask (the view named no people).${opening.gaps.length ? ` Not read: ${opening.gaps.join("; ")}.` : ""}`, usage);
      }

      const lines = records.readConversation(order.runId, order.orderId);
      let attempts = lines.filter((l) => l.type === "question").length;
      let number = Math.max(0, ...lines.map((l) => numberOf(l, lines)));
      const exchanges = exchangesOf(lines);
      let topics: Topic[] = [];
      let failedInARow = 0;
      let stopped = "its topics were covered";

      for (;;) {
        if (ctx.stopping()) throw new StoppedError();
        if (exchanges.length >= budget) {
          stopped = `the budget of ${budget} questions was reached`;
          break;
        }
        if (attempts >= QUESTION_CAP) {
          stopped = `the world's cap of ${QUESTION_CAP} asks was reached`;
          break;
        }
        if (failedInARow >= MAX_FAILED_IN_A_ROW) {
          stopped = `${MAX_FAILED_IN_A_ROW} questions failed in a row`;
          break;
        }
        let plan;
        try {
          plan = await planNext({ models, opening, exchanges, topics, questionsLeft: budget - exchanges.length, usage });
        } catch (err) {
          if (exchanges.length === 0) return failedResult(`Discovery could not plan its first question: ${errorMessage(err)}`, usage);
          stopped = `the planner failed (${errorMessage(err)})`;
          break;
        }
        topics = plan.topics;
        records.writeWorld(order.runId, "discovery-topics", topics);
        if (!plan.next) break;

        const { person, topic, question } = plan.next;
        number += 1;
        const base = { order_id: order.orderId, question_id: `q${number}`, persona_id: person, number, topic };
        let answered = false;
        for (let attempt = 1; attempt <= ATTEMPTS_PER_QUESTION && attempts < QUESTION_CAP; attempt += 1) {
          if (ctx.stopping()) throw new StoppedError();
          records.appendConversation(order.runId, order.orderId, { type: "question", at: now(), ...base, question, attempt, ...(attempt === 1 ? { model_call: plan.call } : {}) });
          attempts += 1;
          try {
            const answer = answerText(await world.call("ask_person", { persona_id: person, question }));
            records.appendConversation(order.runId, order.orderId, { type: "answer", at: now(), ...base, answer });
            exchanges.push({ number, person, topic, question, answer });
            answered = true;
            break;
          } catch (err) {
            records.appendConversation(order.runId, order.orderId, { type: "error", at: now(), ...base, error: errorMessage(err) });
            if (attempt < ATTEMPTS_PER_QUESTION) await sleep(options.retryDelayMs ?? RETRY_DELAY_MS);
          }
        }
        failedInARow = answered ? 0 : failedInARow + 1;
      }

      if (exchanges.length === 0) return failedResult(`Discovery got no answers to ${attempts} asks.`, usage);

      let mold;
      try {
        const body = await writeMoldBody({ models, opening, exchanges, usage });
        mold = finishMold(body, {
          version: MOLD_VERSION,
          client: order.clientName,
          product_id: order.productId,
          order_id: order.orderId,
          run_id: order.runId,
          virtual_now: order.virtualNow,
          tools: { factory: opening.factoryTools.map((t) => t.name), app: opening.appTools.map((t) => t.name) },
          conversation: { path: conversationPath, questions: exchanges.length, answers: exchanges.length },
        });
      } catch (err) {
        return failedResult(`Discovery asked ${exchanges.length} questions but ${errorMessage(err)}`, usage);
      }
      const jsonPath = records.writeMoldJson(order.productId, MOLD_VERSION, mold);
      records.writeMold(order.productId, MOLD_VERSION, renderMold(mold));
      const gaps = opening.gaps.length ? ` Not read: ${opening.gaps.join("; ")}.` : "";
      return {
        outcome: "passed",
        note: `Read the brief, ${opening.people.length} people, ${opening.factoryTools.length} tools, ${opening.policyPages.length} policy pages and ${opening.samples.length} samples. Discovery asked ${exchanges.length} questions (stopped because ${stopped}); mold ${MOLD_VERSION} has ${mold.counts.rules} rules, ${mold.counts.defaults} marked DEFAULT, ${mold.counts.contradictions} contradictions, at ${jsonPath}.${gaps}`,
        ...usageFigures(usage),
      };
    },
  };
}

function failedResult(note: string, usage: Usage): StageResult {
  return { outcome: "failed", note, ...usageFigures(usage) };
}

function usageFigures(usage: Usage): Pick<StageResult, "harness" | "model" | "route" | "tokensIn" | "tokensOut" | "tokens" | "costUsd" | "costKind"> {
  return usage.figures();
}

/** The question number a line belongs to: its own `number`, else the order its question was first asked in. */
function numberOf(line: ConversationLine, all: readonly ConversationLine[]): number {
  if ("number" in line && typeof line.number === "number") return line.number;
  const ids: string[] = [];
  for (const l of all) if (l.type === "question" && !ids.includes(l.question_id)) ids.push(l.question_id);
  return ids.indexOf(line.question_id) + 1;
}

/** The answered questions on file, numbered, oldest first. Works on conversations written before numbers existed. */
export function exchangesOf(lines: readonly ConversationLine[]): Exchange[] {
  const questions = new Map<string, Extract<ConversationLine, { type: "question" }>>();
  const exchanges: Exchange[] = [];
  const order: string[] = [];
  for (const l of lines) {
    if (l.type === "question") {
      if (!questions.has(l.question_id)) order.push(l.question_id);
      questions.set(l.question_id, l);
    } else if (l.type === "answer") {
      const q = questions.get(l.question_id);
      if (!q) continue;
      exchanges.push({
        number: "number" in q && typeof q.number === "number" ? q.number : order.indexOf(l.question_id) + 1,
        person: l.persona_id,
        topic: "topic" in q && typeof q.topic === "string" ? q.topic : q.question_id,
        question: q.question,
        answer: readableAnswer(l.answer),
      });
    }
  }
  return exchanges.sort((a, b) => a.number - b.number);
}

/** `ask_person`'s answer: the person's words, whatever envelope the world put them in. */
export function answerText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result && typeof result === "object") {
    const o = result as Record<string, unknown>;
    for (const key of ["answer", "reply"]) if (typeof o[key] === "string") return o[key] as string;
    if (o.data && typeof o.data === "object") return answerText(o.data);
  }
  return JSON.stringify(result);
}

/** Older conversation files kept the whole envelope as a string: take the person's words out of it. */
function readableAnswer(stored: string): string {
  if (!stored.startsWith("{")) return stored;
  try {
    const text = answerText(JSON.parse(stored));
    return text;
  } catch {
    return stored;
  }
}

const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
