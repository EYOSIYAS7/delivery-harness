// Desk services' POST /model (issue 06): a built product's model call runs on the router's reader stage
// and comes back with its tokens and cost, so the harness can count cost per delivery.
import { afterEach, describe, expect, it } from "vitest";
import { DeskServices } from "../src/desk-services/desk-services.js";
import { keywordReader } from "../src/reading/ticket-reader.js";
import { RouteBudget } from "../src/models/budget.js";
import { ModelRouter } from "../src/models/router.js";
import type { ChatRoute } from "../src/models/types.js";

const reader: ChatRoute = {
  name: "nvidia/nemotron",
  account: "nvidia",
  model: "nemotron",
  async chat(request) {
    return { text: `read: ${request.messages[1]!.content}`, route: "nvidia/nemotron", account: "nvidia", harness: "chat-api", model: "nemotron", tokensIn: 30, tokensOut: 4, costUsd: 0, costKind: "free", durationMs: 5 };
  },
};

let services: DeskServices | undefined;
afterEach(async () => services?.close());

async function post(path: string, body: unknown, token: string, url: string) {
  return (await fetch(`${url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
}

describe("POST /model", () => {
  it("answers a product's model call from the reader stage, with tokens and cost", async () => {
    services = new DeskServices({
      liveWorldOf: () => undefined,
      connectWorld: async () => { throw new Error("no world"); },
      reader: keywordReader,
      models: new ModelRouter({ chat: { reader: [reader] }, agent: {}, budget: new RouteBudget({}) }),
      log: () => {},
    });
    const { url, token } = await services.start();
    expect(await post("/model", { product_id: "p", system: "Read it.", user: "skip next week" }, token, url)).toEqual({
      text: "read: skip next week", tokens_in: 30, tokens_out: 4, cost_usd: 0, cost_kind: "free", route: "nvidia/nemotron",
    });
  });

  it("says so when the harness has no model route", async () => {
    services = new DeskServices({ liveWorldOf: () => undefined, connectWorld: async () => { throw new Error("no world"); }, reader: keywordReader, log: () => {} });
    const { url, token } = await services.start();
    expect(await post("/model", { system: "s", user: "u" }, token, url)).toEqual({ error: "the harness has no model route for products" });
  });
});
