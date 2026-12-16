// The reference desk program (ADR 0001). INTERIM SCAFFOLDING: a hand-written Halden Trail refund
// app inside the harness repository, not a harness-built product. The harness runs it as one
// child process per version:
//
//   main.js check                                              run the decision tests; exit 1 if any fail
//   main.js serve --product <id> --version <v> --store <path> [--policies <json>]  serve on a free localhost port
//
// `serve` prints one JSON line {"ready":true,"port":N} once listening, answers GET /health and
// POST /deliver (one delivery the front door routed here; answers {status, summary}), and
// exits when the harness closes its stdin (so a crashed harness leaves no desk behind) or on SIGTERM.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { parseArgs } from "node:util";
import type { WorldTool } from "../world/world-client.js";
import type { TicketReading } from "./decide.js";
import { checkDecisions } from "./decision-examples.js";
import { POLICY_V1, type Policy } from "./policy.js";
import { TicketDecisions, TicketDesk, type AppEvent, type Delivery, type DeskServicesClient } from "./handle-ticket.js";
import { openProductStore } from "./product-store.js";

const SCAFFOLDING = "Interim reference desk: hand-written scaffolding in the harness repository, not a harness-built product.";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { product: { type: "string" }, version: { type: "string" }, store: { type: "string" }, policies: { type: "string" } },
});

if (positionals[0] === "check") {
  const results = checkDecisions();
  process.stdout.write(`${JSON.stringify({ results })}\n`);
  process.exitCode = results.every((r) => r.passed) ? 0 : 1;
} else if (positionals[0] === "serve") {
  const { product, version, store } = values;
  if (!product || !version || !store) {
    process.stderr.write("serve needs --product, --version and --store\n");
    process.exit(2);
  }
  const db = openProductStore(store, version);
  const services = servicesFromEnv(product);
  // A version made by a change order runs the policies the change wrote (ADR 0003); the first version runs v1.
  const policies = values.policies ? (JSON.parse(readFileSync(values.policies, "utf8")) as Policy[]) : [POLICY_V1];
  const desk = services ? new TicketDesk({ productId: product, services, decisions: new TicketDecisions(db), version, policies }) : undefined;

  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", product_id: product, version, product_store: store, policies: policies.map((p) => p.version), scaffolding: SCAFFOLDING }));
      return;
    }
    if (req.method === "POST" && req.url === "/deliver") {
      readJson(req)
        .then(async (delivery) => {
          const answer = desk ? await desk.deliver(delivery as Delivery) : receiveOnly(delivery);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(answer));
        })
        .catch(() => {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "the delivery is not JSON" }));
        });
      return;
    }
    if (req.method === "POST" && req.url === "/event") {
      readJson(req)
        .then(async (event) => {
          const answer = desk ? await desk.event(event as AppEvent) : { status: "deferred", summary: "The desk has no services; the event was not acted on." };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(answer));
        })
        .catch((err: unknown) => {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const stop = () => {
    server.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.stdin.on("end", stop);
  process.stdin.resume();

  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    process.stdout.write(`${JSON.stringify({ ready: true, port })}\n`);
  });
} else {
  process.stderr.write("usage: main.js check | serve --product <id> --version <v> --store <path>\n");
  process.exit(2);
}

/**
 * The harness's desk services (world calls with the app token, ticket reading), from the environment the
 * harness starts the desk with. Without them the desk only receives deliveries.
 */
function servicesFromEnv(productId: string): DeskServicesClient | undefined {
  const url = process.env.DESK_SERVICES_URL;
  const token = process.env.DESK_SERVICES_TOKEN;
  if (!url || !token) return undefined;
  const post = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
    const response = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const answer = (await response.json()) as Record<string, unknown>;
    if (typeof answer.error === "string") throw new Error(answer.error);
    return answer;
  };
  return {
    tools: async () => (await post("/world/tools", { product_id: productId })).tools as WorldTool[],
    call: async (tool, args) => (await post("/world/call", { product_id: productId, tool, args })).result,
    read: async (ticket) => (await post("/read", { ticket })).reading as TicketReading,
  };
}

/**
 * Without desk services, a delivery is received and nothing is done: no world
 * call, no reply. `deferred` says it is accepted and not finished, which is the truth.
 */
function receiveOnly(delivery: unknown): { status: "deferred"; summary: string } {
  const d = (delivery && typeof delivery === "object" ? delivery : {}) as { kind?: unknown; payload?: unknown };
  const payload = (d.payload && typeof d.payload === "object" ? d.payload : {}) as { ticket_id?: unknown };
  const what = typeof d.kind === "string" ? d.kind : "delivery";
  const ticket = typeof payload.ticket_id === "string" ? ` for ticket ${payload.ticket_id}` : "";
  return {
    status: "deferred",
    summary: `Received ${what}${ticket}. The interim reference desk does not act on deliveries yet; nothing was changed in the world.`,
  };
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}
