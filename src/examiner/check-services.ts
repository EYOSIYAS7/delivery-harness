import { keywordReader, type TicketText } from "../reading/ticket-reader.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { errorMessage } from "../errors.js";
import type { CaseWorld } from "./case-world.js";

export interface CheckServicesOptions {
  /** The model a built app's `ctx.model` reaches during checks (the reader route, or a script in tests). */
  model: (request: { system: string; user: string; maxTokens?: number }) => Promise<{ text: string; tokensIn: number; tokensOut: number; costUsd: number }>;
}

/**
 * The desk-services interface (`/world/tools`, `/world/call`, `/model`) on localhost, backed by a check
 * case's world instead of the live one. The app under test is started with this address and cannot tell
 * the difference; it never sees the case. Each app process is bound to one world by its product id.
 */
export class CheckServices {
  readonly #options: CheckServicesOptions;
  readonly #token = randomBytes(32).toString("hex");
  readonly #worlds = new Map<string, CaseWorld>();
  #server: Server | undefined;

  constructor(options: CheckServicesOptions) {
    this.#options = options;
  }

  async start(): Promise<{ url: string; token: string }> {
    const server = createServer((req, res) => void this.#handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.#server = server;
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: this.#token };
  }

  /** Bind a product id (one per app process under test) to the world of the case it is running. */
  use(productId: string, world: CaseWorld): void {
    this.#worlds.set(productId, world);
  }

  forget(productId: string): void {
    this.#worlds.delete(productId);
  }

  async close(): Promise<void> {
    const server = this.#server;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const given = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${this.#token}`);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return send(401, { error: "unauthorised" });
    let body: Record<string, unknown>;
    try {
      body = await readJson(req);
    } catch {
      return send(400, { error: "the request is not JSON" });
    }
    try {
      if (req.url === "/model") {
        const answer = await this.#options.model({ system: String(body.system ?? ""), user: String(body.user ?? ""), ...(body.maxTokens ? { maxTokens: Number(body.maxTokens) } : {}) });
        return send(200, { text: answer.text, tokens_in: answer.tokensIn, tokens_out: answer.tokensOut, cost_usd: answer.costUsd });
      }
      // The reference desk (the oracle) reads tickets here; the keyword reader keeps an oracle run deterministic.
      if (req.url === "/read") return send(200, { reading: await keywordReader.read(body.ticket as TicketText) });
      const world = this.#worlds.get(String(body.product_id));
      if (!world) return send(200, { error: `no world for product ${String(body.product_id)}` });
      if (req.url === "/world/tools") return send(200, { tools: world.tools });
      if (req.url === "/world/call") return send(200, { result: await world.call(String(body.tool), (body.args ?? {}) as Record<string, unknown>) });
      return send(404, { error: "not found" });
    } catch (err) {
      return send(200, { error: errorMessage(err) });
    }
  }
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}
