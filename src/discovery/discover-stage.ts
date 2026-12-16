import type { ConversationLine } from "../records.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";
import { errorMessage } from "../errors.js";
import { DISCOVERY_QUESTIONS, type DiscoveryQuestion } from "./halden-trail.js";
import { MOLD_VERSION, writeMold } from "./mold.js";

/** The world's cap on `ask_person` per order. */
export const QUESTION_CAP = 60;
const MAX_QUESTION_LENGTH = 500;
const ATTEMPTS_PER_QUESTION = 2;
/** Wait before asking a failed question once more. */
const RETRY_DELAY_MS = 500;

/**
 * Discovery: ask each persona the fixed questions through `ask_person` with the factory token,
 * appending every question and answer to the order's conversation file as it happens, then
 * write the mold. On a resume, questions already answered on file are not asked again.
 */
export function discoverStage(questions: readonly DiscoveryQuestion[] = DISCOVERY_QUESTIONS): Stage {
  for (const q of questions) {
    if (q.text.length > MAX_QUESTION_LENGTH) throw new Error(`question ${q.id} is longer than ${MAX_QUESTION_LENGTH} characters`);
  }
  if (questions.length * ATTEMPTS_PER_QUESTION > QUESTION_CAP) throw new Error("the question list could exceed the per-order cap");

  return {
    name: "discover",
    state: "discovering",
    async run(ctx: StageContext): Promise<StageResult> {
      const { order, records } = ctx;
      const viewNote = await readView(ctx);
      const onFile = records.readConversation(order.runId, order.orderId);
      let asked = onFile.filter((l) => l.type === "question").length;
      const answered = new Set(onFile.filter((l) => l.type === "answer").map((l) => l.question_id));

      for (const q of questions) {
        if (answered.has(q.id)) continue;
        for (let attempt = 1; attempt <= ATTEMPTS_PER_QUESTION; attempt += 1) {
          if (ctx.stopping()) throw new StoppedError();
          if (asked >= QUESTION_CAP) break;
          const base = { order_id: order.orderId, question_id: q.id, persona_id: q.persona };
          records.appendConversation(order.runId, order.orderId, { type: "question", at: now(), ...base, question: q.text });
          asked += 1;
          try {
            const result = await ctx.world.call("ask_person", { persona_id: q.persona, question: q.text });
            records.appendConversation(order.runId, order.orderId, { type: "answer", at: now(), ...base, answer: answerText(result) });
            break;
          } catch (err) {
            records.appendConversation(order.runId, order.orderId, { type: "error", at: now(), ...base, error: errorMessage(err) });
            if (attempt < ATTEMPTS_PER_QUESTION) await sleep(RETRY_DELAY_MS);
          }
        }
      }

      const answers = latestAnswers(records.readConversation(order.runId, order.orderId));
      if (answers.size === 0) return { outcome: "failed", note: `Discovery got no answers to ${asked} questions.` };
      const worldTools = (await ctx.world.listTools()).map((t) => t.name);
      const conversation = records.relative(records.conversationPath(order.runId, order.orderId));
      const path = records.writeMold(order.productId, MOLD_VERSION, writeMold(order, answers, asked, conversation, worldTools));
      return {
        outcome: "passed",
        note: `${viewNote} Discovery asked ${asked} questions and got ${answers.size} answers; mold ${MOLD_VERSION} written to ${path}.`,
      };
    },
  };
}

/** Read the brief, people and clock with `view`, and keep the answer in the run's records. Never fails discovery. */
async function readView(ctx: StageContext): Promise<string> {
  try {
    const view = await ctx.world.call("view", {});
    ctx.records.writeWorld(ctx.order.runId, "view", view);
    return "Read the brief and people with view.";
  } catch (err) {
    return `view failed (${errorMessage(err)}).`;
  }
}

function latestAnswers(lines: ConversationLine[]): Map<string, string> {
  const answers = new Map<string, string>();
  for (const line of lines) if (line.type === "answer") answers.set(line.question_id, line.answer);
  return answers;
}

/** `ask_person`'s answer: its `answer` field when it has one (the result schema is not published yet). */
function answerText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result && typeof result === "object" && "answer" in result && typeof result.answer === "string") return result.answer;
  return JSON.stringify(result);
}


const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
