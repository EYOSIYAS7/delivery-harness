import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { errorMessage } from "../errors.js";
import type { TicketReader, TicketText } from "../reading/ticket-reader.js";
import type { ModelRouter } from "../models/router.js";
import type { ConnectWorld, WorldClient } from "../world/world-client.js";

/** A live-world call that has not answered by then is given up, so a delivery never hangs on one. */
const WORLD_CALL_TIMEOUT_MS = 15_000;

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms / 1000} s`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export interface DeskServicesOptions {
  /** The live world (URL and app token) of a product's newest order, or undefined when none. */
  liveWorldOf: (productId: string) => { url: string; token: string } | undefined;
  connectWorld: ConnectWorld;
  reader: TicketReader;
  /** Model calls for built products (`POST /model`), on the router's `reader` stage (ADR 0010). */
  models?: ModelRouter;
  log: (line: string) => void;
}

/** Where a desk process reaches its services, and the secret it must show. */
export interface DeskServicesAddress {
  url: string;
  token: string;
}

/**
 * The harness's services for its desk processes, on localhost only: live-world calls made with the
 * product's **app token** (the desk never holds a token), and ticket reading. Each request must carry
 * the secret the harness gave its desks at start.
 *
 *   POST /world/tools {product_id}               → {tools}
 *   POST /world/call  {product_id, tool, args}   → {result} | {error}
 *   POST /read        {ticket: TicketText}       → {reading} | {error}
 *   POST /model       {product_id, system, user, maxTokens} → {text, tokens_in, tokens_out, cost_usd, route} | {error}
 */
export class DeskServices {
  readonly #options: DeskServicesOptions;
  readonly #token = randomBytes(32).toString("hex");
  readonly #worlds = new Map<string, Promise<WorldClient>>();
  #server: Server | undefined;
  #address: DeskServicesAddress | undefined;

  constructor(options: DeskServicesOptions) {
    this.#options = options;
  }

  get address(): DeskServicesAddress {
    if (!this.#address) throw new Error("desk services are not started");
    return this.#address;
  }

  async start(): Promise<DeskServicesAddress> {
    const server = createServer((req, res) => void this.#handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.#server = server;
    const { port } = server.address() as AddressInfo;
    this.#address = { url: `http://127.0.0.1:${port}`, token: this.#token };
    return this.#address;
  }

  async close(): Promise<void> {
    await Promise.all([...this.#worlds.values()].map((w) => w.then((c) => c.close()).catch(() => {})));
    this.#worlds.clear();
    const server = this.#server;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const answer = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!this.#authorised(req.headers.authorization)) return answer(401, { error: "unauthorised" });
    let body: Record<string, unknown>;
    try {
      body = (await readJson(req)) as Record<string, unknown>;
    } catch {
      return answer(400, { error: "the request is not JSON" });
    }
    try {
      if (req.method === "POST" && req.url === "/world/tools") {
        const world = await withTimeout(this.#world(String(body.product_id)), WORLD_CALL_TIMEOUT_MS, "connecting to the live world");
        return answer(200, { tools: await withTimeout(world.listTools(), WORLD_CALL_TIMEOUT_MS, "the live world's tool list") });
      }
      if (req.method === "POST" && req.url === "/world/call") {
        const productId = String(body.product_id);
        const tool = String(body.tool);
        const world = await withTimeout(this.#world(productId), WORLD_CALL_TIMEOUT_MS, "connecting to the live world");
        const started = Date.now();
        try {
          const result = await withTimeout(world.call(tool, (body.args ?? {}) as Record<string, unknown>), WORLD_CALL_TIMEOUT_MS, `live world ${tool}`);
          this.#options.log(`desk ${productId}: live world ${tool} in ${Date.now() - started} ms`);
          return answer(200, { result });
        } catch (err) {
          this.#options.log(`desk ${productId}: live world ${tool} failed (${errorMessage(err)})`);
          return answer(200, { error: errorMessage(err) });
        }
      }
      if (req.method === "POST" && req.url === "/read") {
        const reading = await this.#options.reader.read(body.ticket as TicketText);
        return answer(200, { reading });
      }
      if (req.method === "POST" && req.url === "/model") {
        const models = this.#options.models;
        if (!models) return answer(200, { error: "the harness has no model route for products" });
        const result = await models.chat("reader", {
          messages: [
            { role: "system", content: String(body.system ?? "") },
            { role: "user", content: String(body.user ?? "") },
          ],
          maxTokens: Math.min(Number(body.maxTokens ?? 800) || 800, 4000),
        });
        this.#options.log(`desk ${String(body.product_id)}: model ${result.route} in ${result.durationMs} ms (${result.tokensIn}+${result.tokensOut} tokens, $${result.costUsd.toFixed(5)} ${result.costKind})`);
        return answer(200, { text: result.text, tokens_in: result.tokensIn, tokens_out: result.tokensOut, cost_usd: result.costUsd, cost_kind: result.costKind, route: result.route });
      }
      return answer(404, { error: "not found" });
    } catch (err) {
      return answer(200, { error: errorMessage(err) });
    }
  }

  #authorised(header: string | undefined): boolean {
    const given = Buffer.from(header ?? "");
    const expected = Buffer.from(`Bearer ${this.#token}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** One live-world connection per product, made with its app token. */
  #world(productId: string): Promise<WorldClient> {
    const known = this.#worlds.get(productId);
    if (known) return known;
    const endpoint = this.#options.liveWorldOf(productId);
    if (!endpoint) return Promise.reject(new Error(`no live world for product ${productId}`));
    const connecting = this.#options.connectWorld(endpoint);
    connecting.catch(() => this.#worlds.delete(productId));
    this.#worlds.set(productId, connecting);
    return connecting;
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}
