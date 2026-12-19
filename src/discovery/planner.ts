import { z } from "zod";
import type { Opening } from "./opening.js";
import { DATA_RULE, dataBlock, extractJson } from "./data-block.js";
import { DISCOVERY_STAGE, Usage, type DiscoveryModels } from "./model-calls.js";
import type { Exchange } from "./mold-schema.js";

export const MAX_QUESTION_LENGTH = 500;

const topicSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(["open", "answered", "defaulted"]),
  note: z.string().default(""),
});
const planSchema = z.object({
  topics: z.array(topicSchema),
  next: z.object({ person: z.string().min(1), topic: z.string().min(1), question: z.string().min(1).max(MAX_QUESTION_LENGTH) }).nullable(),
});

export type Topic = z.infer<typeof topicSchema>;
export interface Plan {
  topics: Topic[];
  next: { person: string; topic: string; question: string } | null;
}

const SYSTEM = `You lead discovery for a software harness that builds a client's desk app. You decide what to ask which person, one question at a time, until the open topics are covered. You never write the app; a later step does, from the answers.

${DATA_RULE}

Method:
- Keep a list of topics: what the app must know that the brief, the tools and the policy pages leave open (limits and who approves, what goes to a person, time zones and cutoffs, money units, which channel for what, what each kind of request does, the exceptions, who decides when two sources disagree).
- Do not ask what the brief, a policy page or a sample already states plainly. Ask who owns a topic: the person whose role it is.
- Ask short, concrete questions (under ${MAX_QUESTION_LENGTH} characters, one thing each). If a policy page and a person may disagree, ask the person the policy's figure and let them say.
- When an answer settles a topic, mark it "answered". When a topic cannot be settled by the people, mark it "defaulted" with a note saying what the default will be and why.
- When every topic is answered or defaulted, reply with "next": null.

Reply with one JSON object only, no other text:
{"topics":[{"id":"t1","title":"...","status":"open|answered|defaulted","note":"..."}],"next":{"person":"<person id>","topic":"<topic id>","question":"..."}|null}`;

/** The opening, as the prompts show it (clipped so a prompt stays small). */
export function openingBlocks(opening: Opening): string {
  return [
    dataBlock("brief", opening.brief),
    dataBlock("people", opening.people),
    dataBlock("tools", opening.factoryTools.map((t) => ({ name: t.name, args: Object.keys(t.inputSchema.properties ?? {}) }))),
    dataBlock("policy_pages", opening.policyPages),
    dataBlock("samples", opening.samples),
  ].join("\n\n");
}

export function conversationBlock(exchanges: readonly Exchange[], answerLimit = 700): string {
  return dataBlock("conversation", exchanges.map((e) => ({ ...e, answer: e.answer.length > answerLimit ? `${e.answer.slice(0, answerLimit)}…` : e.answer })));
}

/**
 * Ask the model for the topics' state and the next question. A malformed reply or a question to someone who is
 * not a person here is asked again once with the problem named; a second failure throws.
 */
export async function planNext(options: {
  models: DiscoveryModels;
  opening: Opening;
  exchanges: readonly Exchange[];
  topics: readonly Topic[];
  questionsLeft: number;
  usage: Usage;
}): Promise<Plan & { call: ReturnType<typeof Usage.of> }> {
  const { models, opening, exchanges, topics, questionsLeft, usage } = options;
  const user = [
    openingBlocks(opening),
    dataBlock("topics", topics),
    conversationBlock(exchanges),
    `Questions left: ${questionsLeft}. ${questionsLeft <= 3 ? "Few are left: ask only what the app cannot do without, and default the rest." : ""}`,
  ].join("\n\n");
  const knownPeople = new Set(opening.people.map((p) => p.id));
  const asked = new Set(exchanges.map((e) => `${e.person}|${normal(e.question)}`));

  let problem = "";
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const reply = await models.chat(DISCOVERY_STAGE, {
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: problem ? `${user}\n\nYour last reply was refused: ${problem}\nReply again with the JSON object.` : user },
      ],
      // The reply restates every topic, so it grows with the conversation: 1500 tokens cut it off mid-JSON on
      // contract-check attempt 15 (16 questions in), and every retry hit the same cap.
      maxTokens: PLANNER_MAX_TOKENS,
      temperature: attempt === 0 ? 0.2 : 0.6,
    });
    usage.add(reply);
    try {
      const plan = planSchema.parse(extractJson(reply.text));
      const next = plan.next;
      if (next) {
        if (knownPeople.size > 0 && !knownPeople.has(next.person)) throw new Error(`"${next.person}" is not one of the people (${[...knownPeople].join(", ")})`);
        if (asked.has(`${next.person}|${normal(next.question)}`)) {
          throw new Error("that question was already asked of that person and answered; use that answer, ask a different question, ask someone else, or mark the topic answered or defaulted");
        }
      }
      return { topics: plan.topics, next, call: Usage.of(reply) };
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`the planner gave no usable next question (${problem})`);
}

export const PLANNER_MAX_TOKENS = 6000;

/** A question may be tried this many times when the planner's reply is refused. */
const ATTEMPTS = 3;
const normal = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** One model call that picks up to five read-only calls worth sampling on the practice copy. */
export async function chooseSamples(options: {
  models: DiscoveryModels;
  brief: string;
  tools: Array<{ name: string; args: string[]; required: string[] }>;
  pages: Opening["policyPages"];
  usage: Usage;
}): Promise<Array<{ tool: string; args: Record<string, unknown> }>> {
  const reply = await options.models.chat(DISCOVERY_STAGE, {
    messages: [
      {
        role: "system",
        content: `You pick a few sample reads from a client's practice data so discovery can see what its records look like. Choose at most 5 read-only calls. Use only argument values the brief or policy pages give you; if none do, choose none.\n\n${DATA_RULE}\n\nReply with one JSON object only: {"calls":[{"tool":"<name>","args":{...}}]}`,
      },
      { role: "user", content: [dataBlock("brief", options.brief), dataBlock("tools", options.tools), dataBlock("policy_pages", options.pages)].join("\n\n") },
    ],
    maxTokens: 600,
    temperature: 0,
  });
  options.usage.add(reply);
  const parsed = z.object({ calls: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).default({}) })) }).parse(extractJson(reply.text));
  return parsed.calls;
}
