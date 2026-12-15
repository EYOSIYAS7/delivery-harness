import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import type { HarnessIdentity } from "./identity.js";
import { buildMcpServer } from "./mcp-server.js";
import { openHarnessStore } from "./harness-store.js";
import { WebhookIdGuard, type StoredResponse } from "./webhook-id-guard.js";
import { createSignatureVerifier } from "./signature.js";
import { OrderPipeline } from "./orders/order-pipeline.js";
import { OrderStore } from "./orders/order-store.js";
import { stagesFor } from "./orders/stages.js";
import { Records } from "./records.js";
import type { ConnectWorld } from "./world/world-client.js";
import { DeskProcesses } from "./versions/desk-processes.js";
import { VersionStore } from "./versions/version-store.js";
import { errorMessage } from "./errors.js";

export interface FrontDoorOptions {
  /** The `whsec_` registration secret Sim Hours signs calls with. Never logged. */
  secret: string;
  /** Path of the harness state store (SQLite). */
  dbPath: string;
  identity: HarnessIdentity;
  /** 0 picks a free port. */
  port: number;
  hostname?: string;
  log?: (line: string) => void;
  /** How the harness reaches a world (the real MCP world client, or the fake world in tests). */
  connectWorld: ConnectWorld;
  /** Where the ledger, conversations and molds are written. */
  recordsDir: string;
  /** The harness commit, recorded in the ledger and release records. */
  commit: string;
  /** Why the harness tree no longer matches `commit` (uncommitted changes, a moved HEAD), or null when it does. */
  checkSource: () => string | null;
  /** The command that runs the reference desk program; `check` or `serve …` is appended. */
  deskCommand: readonly string[];
  /** Where each product's store lives. Defaults to `products/` beside the harness store. */
  productsDir?: string;
  /** How long a started version has to pass its health check. Defaults to 10 s. */
  healthWaitMs?: number;
}

export interface FrontDoor {
  url: string;
  /** The product's live version and the local URL its process listens on, while it runs. */
  liveVersion(productId: string): { version: string; url: string } | undefined;
  close(): Promise<void>;
}

export async function startFrontDoor(options: FrontDoorOptions): Promise<FrontDoor> {
  if (!options.secret.startsWith("whsec_")) throw new Error("the registration secret must be a whsec_... secret");
  const log = options.log ?? ((line: string) => console.log(line));
  const verifySignature = createSignatureVerifier(options.secret);
  const db = openHarnessStore(options.dbPath);
  const webhookIds = new WebhookIdGuard(db);
  const versions = new VersionStore(db);
  const desks = new DeskProcesses({
    command: options.deskCommand,
    productsDir: options.productsDir ?? join(dirname(options.dbPath), "products"),
    log,
  });
  const gate = {
    versions,
    desks,
    repoUrl: options.identity.repo_url,
    commit: options.commit,
    checkSource: options.checkSource,
    healthWaitMs: options.healthWaitMs ?? 10_000,
  };
  const orders = new OrderPipeline({
    store: new OrderStore(db),
    records: new Records(options.recordsDir),
    connectWorld: options.connectWorld,
    commit: options.commit,
    stagesFor: (kind) => stagesFor(kind, gate),
    log,
  });
  const app = new Hono();

  app.all("/mcp", async (c) => {
    // Verify on the exact bytes received, before anything parses them.
    const rawBody = new Uint8Array(await c.req.raw.arrayBuffer());
    const check = verifySignature(rawBody, c.req.raw.headers);
    if (!check.ok) {
      log(`front door: refused unsigned or badly signed call (${check.reason})`);
      return c.json(jsonRpcError(-32001, "Unauthorized: invalid webhook signature"), 401);
    }

    const outcome = await webhookIds.run(check.webhookId, rawBody, () =>
      handleMcp(options.identity, orders, rebuildRequest(c.req.raw, rawBody)),
    );
    if (outcome.kind === "replay") {
      log(`front door: refused repeated webhook-id ${check.webhookId} with a different body`);
      return c.json(jsonRpcError(-32002, "Conflict: webhook-id already used with a different body"), 409);
    }
    if (outcome.kind === "repeat") log(`front door: answered repeated webhook-id ${check.webhookId} from storage`);
    return toResponse(outcome.response);
  });

  const hostname = options.hostname ?? "127.0.0.1";
  const { server, port } = await new Promise<{ server: ReturnType<typeof serve>; port: number }>((resolve) => {
    const s = serve({ fetch: app.fetch, port: options.port, hostname }, (info: AddressInfo) =>
      resolve({ server: s, port: info.port }),
    );
  });

  // Live versions run again before any order resumes: their processes ended with the last run.
  for (const live of versions.allLive()) {
    await desks.start(live.productId, live.version).catch((err: unknown) => {
      log(`desk ${live.productId} ${live.version}: could not start again (${errorMessage(err)})`);
    });
  }
  orders.resumeUnfinished();

  return {
    url: `http://${hostname}:${port}/mcp`,
    liveVersion(productId) {
      const version = versions.live(productId);
      const url = version && desks.url(productId, version);
      return version && url ? { version, url } : undefined;
    },
    close: async () => {
      await orders.close();
      await desks.stopAll();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    },
  };
}

/** One MCP request through a fresh stateless server; the answer is buffered so it can be stored. */
async function handleMcp(identity: HarnessIdentity, orders: OrderPipeline, request: Request): Promise<StoredResponse> {
  const server = buildMcpServer(identity, orders);
  // No sessionIdGenerator: stateless mode. JSON responses, as Sim Hours' own server uses.
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request);
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: await response.text(),
    };
  } finally {
    await server.close();
  }
}

function toResponse(stored: StoredResponse): Response {
  const headers = new Headers();
  if (stored.contentType) headers.set("content-type", stored.contentType);
  // Empty answers (202 for notifications) must be sent with no body at all.
  return new Response(stored.body === "" ? null : stored.body, {
    status: stored.status,
    headers,
  });
}

function jsonRpcError(code: number, message: string) {
  return { jsonrpc: "2.0" as const, id: null, error: { code, message } };
}

/** The original request's body stream is spent; hand the transport the same bytes again. */
function rebuildRequest(original: Request, rawBody: Uint8Array): Request {
  const hasBody = original.method !== "GET" && original.method !== "HEAD";
  return new Request(original.url, {
    method: original.method,
    headers: original.headers,
    ...(hasBody ? { body: rawBody } : {}),
  });
}
