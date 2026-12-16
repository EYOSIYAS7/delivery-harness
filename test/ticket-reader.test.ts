// The ticket readers (ADR 0004): facts from the customer's words, never a decision.
import { describe, expect, it } from "vitest";
import { keywordReader, modelReader, readerChain, type TicketText } from "../src/reading/ticket-reader.js";

const ticket = (text: string, extra: Partial<TicketText> = {}): TicketText => ({
  ticketId: "T-1",
  subject: "Return",
  text,
  customerEmail: "pat@example.com",
  lines: [{ lineId: "L1", name: "Rain jacket" }],
  ...extra,
});

describe("the keyword reader", () => {
  it.each([
    ["I want a refund, never worn and the tags are still on.", { wantedOutcome: "refund", condition: "unused", confident: true }],
    ["Wore it on two hikes, can I return it?", { condition: "used" }],
    ["It arrived damaged, the box was crushed and the pole is cracked.", { damagedOnArrival: true, defect: false }],
    ["After a month the zipper broke.", { defect: true, damagedOnArrival: false }],
    ["You sent me the wrong size.", { wrongItem: true, confident: true }],
    ["The stove caught fire in my tent.", { injuryOrSafety: true }],
    ["My lawyer will be in touch.", { legalThreat: true }],
    ["Hello? Anyone there?", { confident: false, wantedOutcome: "unclear" }],
    ["Order HT-1001: I'd like store credit please.", { orderNumber: "HT-1001", wantedOutcome: "credit" }],
  ] as const)("reads %j", async (text, expected) => {
    expect(await keywordReader.read(ticket(text, { subject: "Question" }))).toMatchObject(expected);
  });

  it("names the lines a customer mentions on a multi-line order", async () => {
    const reading = await keywordReader.read(
      ticket("Please refund the trekking poles, unused.", {
        lines: [
          { lineId: "L1", name: "Rain jacket" },
          { lineId: "L2", name: "Trekking poles" },
        ],
      }),
    );
    expect(reading.items).toEqual([{ lineId: "L2" }]);
  });
});

const modelAnswer = (content: string, status = 200): typeof fetch =>
  (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })) as typeof fetch;

const GOOD = JSON.stringify({
  confident: true,
  wanted_outcome: "refund",
  items: [{ line_id: "L1", kit_part_id: null, missing_parts: false }],
  condition: "unused",
  defect: false,
  damaged_on_arrival: false,
  wrong_item: false,
  injury_or_safety: false,
  legal_threat: false,
  order_number: "HT-1001",
  email: null,
});

describe("the model reader", () => {
  it("turns the model's JSON into a reading", async () => {
    const reader = modelReader({ apiKey: "k", fetch: modelAnswer(`Here you go:\n${GOOD}`) });
    expect(await reader.read(ticket("refund please"))).toMatchObject({
      wantedOutcome: "refund",
      items: [{ lineId: "L1" }],
      condition: "unused",
      orderNumber: "HT-1001",
    });
  });

  it("shows the model a kit's parts with their ids, so it can name the one returned (E9)", async () => {
    let prompt = "";
    const capture = (async (_url: string, init: RequestInit) => {
      prompt = String(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: GOOD.replace('"kit_part_id":null', '"kit_part_id":"pan"') } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const reader = modelReader({ apiKey: "k", fetch: capture });
    const kitTicket = { ...ticket("I'm sending back the pan from the cook kit"), lines: [{ lineId: "L1", name: "Cook kit", kitParts: [{ partId: "pot", name: "Pot" }, { partId: "pan", name: "Pan" }] }] };
    expect((await reader.read(kitTicket)).items).toEqual([{ lineId: "L1", kitPartId: "pan" }]);
    expect(prompt).toContain("L1: Cook kit (kit parts: pot = Pot, pan = Pan)");
  });

  it("fails on an answer that is not the reading schema", async () => {
    const reader = modelReader({ apiKey: "k", fetch: modelAnswer('{"wanted_outcome":"refund"}') });
    await expect(reader.read(ticket("refund please"))).rejects.toThrow(/schema/);
  });

  it("fails when it names an order line that does not exist", async () => {
    const reader = modelReader({ apiKey: "k", fetch: modelAnswer(GOOD.replace('"L1"', '"L9"')) });
    await expect(reader.read(ticket("refund please"))).rejects.toThrow(/does not exist/);
  });

  it("fails on a rate limit", async () => {
    const reader = modelReader({ apiKey: "k", fetch: modelAnswer("", 429) });
    await expect(reader.read(ticket("refund please"))).rejects.toThrow(/429/);
  });
});

describe("the reader chain", () => {
  it("falls back to the next reader when one fails, and logs why", async () => {
    const lines: string[] = [];
    const chain = readerChain([modelReader({ apiKey: "k", fetch: modelAnswer("", 503) }), keywordReader], (l) => lines.push(l));
    expect(await chain.read(ticket("Refund please, never worn."))).toMatchObject({ wantedOutcome: "refund", condition: "unused" });
    expect(lines.join("\n")).toMatch(/could not read ticket T-1 after \d+ ms \(the model answered HTTP 503\)/);
  });
});
