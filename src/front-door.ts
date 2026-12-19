import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import type { HarnessIdentity } from "./identity.js";
import { buildMcpServer, FrontDoorTools } from "./mcp-server.js";
import { RelayConnection } from "./relay/relay.js";
import { parseRawEnvelope, recordWebhook } from "./webhooks.js";
import { openHarnessStore } from "./harness-store.js";
import { WebhookIdGuard, type StoredResponse } from "./webhook-id-guard.js";
import { createSignatureVerifier } from "./signature.js";
import { Deliveries } from "./deliveries/deliveries.js";
import { OrderPipeline } from "./orders/order-pipeline.js";
import { OrderStore } from "./orders/order-store.js";
import { stagesFor } from "./orders/stages.js";
import { Records } from "./records.js";
import type { ProductRepos } from "./build/implement-stage.js";
import type { ConnectWorld } from "./world/world-client.js";
import { DeskProcesses } from "./versions/desk-processes.js";
import { VersionStore } from "./versions/version-store.js";
import { errorMessage } from "./errors.js";
import { DeskServices } from "./desk-services/desk-services.js";
import type { ModelRouter } from "./models/router.js";
import { MOLD_VERSION } from "./discovery/mold-schema.js";
import { keywordReader, type TicketReader } from "./reading/ticket-reader.js";
import type { PolicyReader } from "./reading/policy-reader.js";
import { existsSync } from "node:fs";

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
  /** The front door's public https address (the ngrok static domain), with no path. Empty: no release is cut. */
  publicUrl: string;
  /** A practice customer id or email the gate's smoke test looks up orders with; empty skips that read. */
  smokeQuery?: string;
  /**
   * The Relay transport: when set, the harness connects out to Sim Hours' relay and takes its calls from
   * the inbox; release records then carry no webhook URL or health endpoint. The HTTPS front door still
   * listens locally.
   */
  relay?: { url: string; key: string; connect: ConnectWorld; waitS?: number };
  /** Reads change orders into policy settings. Defaults to the pattern reader. */
  policyReader?: PolicyReader;
  /** How long an old version drains after a change switches traffic away from it. Defaults to 30 s. */
  drainMs?: number;
  /** Reads tickets for the desks (ADR 0004). Defaults to the keyword reader. */
  ticketReader?: TicketReader;
  /** The model routes (ADR 0010): built products' model calls, and the harness's own stages. */
  models?: ModelRouter;
  /** The GitHub App the build stage makes product repositories with (issue 05). Without it a new product's build fails. */
  repos?: ProductRepos;
  /** Where each run's working copy is built (default `<state folder>/builds`). */
  buildsDir?: string;
  /** `bwrap` arguments that wrap the product's own test run (no network); unset: run it directly. */
  buildSandbox?: (cwd: string) => string[];
  /** What an order's gate puts live: the built product (default) or the interim reference desk (ADR 0001). */
  deploy?: "built" | "reference";
  /** Where each deployed version's own checkout goes (default `<state folder>/versions`). */
  versionsDir?: string;
  /** `bwrap` arguments for a deployed built product: its checkout, and the folder of its store (writable). Unset: run it directly. */
  deploySandbox?: (dir: string, store: string) => string[];
  /** Where the examiner's checks are kept (default `<state folder>/checks`): outside the product repository and the builder's sandbox. */
  checksDir?: string;
  /** `bwrap` arguments (network kept) that wrap a built app while the gate runs it; unset: run it directly. */
  checkSandbox?: (cwd: string) => string[];
  /** Plant bugs in copies of the app and record what the checks catch (default true). */
  plantedBugs?: boolean;
  /** Release the best version when the checks cannot all pass, recording what failed (default false: the gate blocks). */
  gateAdvisory?: boolean;
  /** Waits before each new try of a practice call that failed for a temporary reason (default 1, 3, 9 s). */
  practiceRetryDelaysMs?: readonly number[];
  /** The build stage's wall-clock limit in ms (default 45 minutes). */
  buildLimitMs?: number;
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
  const records = new Records(options.recordsDir);
  const orderStore = new OrderStore(db);
  const deskServices = new DeskServices({
    liveWorldOf: (productId) => orderStore.liveWorldOf(productId),
    connectWorld: options.connectWorld,
    reader: options.ticketReader ?? keywordReader,
    ...(options.models ? { models: options.models } : {}),
    log,
  });
  await deskServices.start();
  const desks = new DeskProcesses({
    command: options.deskCommand,
    productsDir: options.productsDir ?? join(dirname(options.dbPath), "products"),
    log,
    services: () => deskServices.address,
    policiesFile: (productId, version) => {
      const path = records.policiesPath(productId, version);
      return existsSync(path) ? path : undefined;
    },
    built: (productId, version) => {
      const dir = versions.productDir(productId, version);
      return dir ? { dir, ...(options.deploySandbox ? { sandbox: options.deploySandbox } : {}) } : undefined;
    },
  });
  const buildsDir = options.buildsDir ?? join(dirname(options.dbPath), "builds");
  const gate = {
    versions,
    desks,
    repoUrl: options.identity.repo_url,
    commit: options.commit,
    checkSource: options.checkSource,
    buildsDir: options.buildsDir ?? join(dirname(options.dbPath), "builds"),
    versionsDir: options.versionsDir ?? join(dirname(options.dbPath), "versions"),
    deploy: options.deploy ?? ("built" as const),
    healthWaitMs: options.healthWaitMs ?? 10_000,
    publicUrl: options.publicUrl.replace(/\/+$/, ""),
    transport: options.relay ? ("relay" as const) : ("https" as const),
    smokeQuery: options.smokeQuery ?? "",
    smokeChannel: (productId: string) => firstMoldChannel(records, productId),
    ...(options.gateAdvisory ? { advisory: true } : {}),
    ...(options.practiceRetryDelaysMs ? { practiceRetryDelaysMs: options.practiceRetryDelaysMs } : {}),
    connectWorld: options.connectWorld,
    policiesPath: (productId: string, version: string) => records.policiesPath(productId, version),
    ...(options.policyReader ? { policyReader: options.policyReader } : {}),
    ...(options.drainMs !== undefined ? { drainMs: options.drainMs } : {}),
  };
  const deliveries = new Deliveries({ db, versions, desks, log, records });
  const orders = new OrderPipeline({
    store: orderStore,
    records,
    connectWorld: options.connectWorld,
    commit: options.commit,
    stagesFor: (order) =>
      stagesFor(
        order,
        gate,
        options.models,
        {
          repos: options.repos,
          agents: options.models,
          buildsDir,
          harnessCommit: options.commit,
          ...(options.buildSandbox ? { testSandbox: options.buildSandbox } : {}),
          ...(options.buildLimitMs !== undefined ? { buildLimitMs: options.buildLimitMs } : {}),
        },
        {
          models: options.models,
          repos: options.repos,
          checksDir: options.checksDir ?? join(dirname(options.dbPath), "checks"),
          gateDir: join(dirname(options.dbPath), "gate"),
          buildsDir,
          harnessCommit: options.commit,
          // Halden Trail's reference desk is an oracle for the examiner's cases (ADR 0001); no other client has one.
          oracle: { command: options.deskCommand, cwd: dirname(options.dbPath) },
          ...(options.checkSandbox ? { appSandbox: options.checkSandbox } : {}),
          ...(options.plantedBugs !== undefined ? { plantedBugs: options.plantedBugs } : {}),
          ...(options.gateAdvisory ? { advisory: true } : {}),
        },
      ),
    log,
  });
  const tools = new FrontDoorTools(options.identity, orders, deliveries);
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
      handleMcp(tools, rebuildRequest(c.req.raw, rawBody)),
    );
    if (outcome.kind === "repeat") log(`front door: answered repeated webhook-id ${check.webhookId} from storage`);
    if (outcome.kind === "repeat-new-body") {
      log(`front door: repeated webhook-id ${check.webhookId} with a different body; handled again, the tool's own key answers`);
    }
    return toResponse(outcome.response);
  });

  // The live version's health, for the release record's `endpoints.health`. Not signed: a plain check.
  app.get("/health/:productId", async (c) => {
    const productId = c.req.param("productId");
    const version = versions.live(productId);
    if (!version) return c.json({ status: "not_live", product_id: productId }, 503);
    const problem = await desks.health(productId, version);
    if (problem) return c.json({ status: "unhealthy", product_id: productId, version, problem }, 503);
    return c.json({ status: "ok", product_id: productId, version });
  });

  // The app's webhook URL: events from the world, signed with that product's order's webhook secret.
  // Each verified event is recorded, acknowledged at once, and handed to the live version (ticket 08).
  app.post("/webhooks/:productId", async (c) => {
    const productId = c.req.param("productId");
    const secret = orderStore.webhookSecretOf(productId);
    if (!secret) return c.json({ error: `no product ${productId} with a webhook secret` }, 404);
    const rawBody = new Uint8Array(await c.req.raw.arrayBuffer());
    let check;
    try {
      check = createSignatureVerifier(secret)(rawBody, c.req.raw.headers);
    } catch (err) {
      log(`webhook ${productId}: the order's webhook secret is unusable (${errorMessage(err)})`);
      return c.json({ error: "the webhook secret could not be used" }, 500);
    }
    if (!check.ok) {
      log(`webhook ${productId}: refused unsigned or badly signed webhook (${check.reason})`);
      return c.json({ error: "invalid webhook signature" }, 401);
    }
    const event = parseRawEnvelope(rawBody);
    recordWebhook(records, log, productId, check.webhookId, event);
    deliveries.forwardEvent(productId, { type: event.type, data: event.data, webhookId: check.webhookId });
    return c.json({ received: true });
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

  const relay = options.relay
    ? new RelayConnection({
        ...options.relay,
        tools,
        orders: orderStore,
        records,
        db,
        log,
        onWebhook: (productId, event) => deliveries.forwardEvent(productId, event),
      })
    : undefined;
  relay?.start();

  return {
    url: `http://${hostname}:${port}/mcp`,
    liveVersion(productId) {
      const version = versions.live(productId);
      const url = version && desks.url(productId, version);
      return version && url ? { version, url } : undefined;
    },
    close: async () => {
      await relay?.close();
      await orders.close();
      await desks.stopAll();
      await deskServices.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    },
  };
}

/** One MCP request through a fresh stateless server; the answer is buffered so it can be stored. */
async function handleMcp(tools: FrontDoorTools, request: Request): Promise<StoredResponse> {
  const server = buildMcpServer(tools);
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

/** The first channel the product's mold names, if its mold is on file. */
function firstMoldChannel(records: Records, productId: string): string | undefined {
  try {
    const mold = records.readMoldJson(productId, MOLD_VERSION) as { channels?: Array<{ name?: unknown }> };
    const name = mold.channels?.[0]?.name;
    return typeof name === "string" && name !== "" ? name : undefined;
  } catch {
    return undefined;
  }
}
