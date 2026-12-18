// Seam A test harness: start the front door and call it exactly as Sim Hours does,
// with every HTTP request signed per Standard Webhooks.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Webhook } from "standardwebhooks";
import { startFrontDoor, type FrontDoor, type FrontDoorOptions } from "../src/front-door.js";
import { createFakeWorld } from "./fake-world.js";
import { LocalRepos } from "./fake-repos.js";
import { scriptedModels } from "./scripted-models.js";

export const TEST_SECRET = `whsec_${Buffer.from("seam-a test registration secret!").toString("base64")}`;
export const OTHER_SECRET = `whsec_${Buffer.from("not the registered secret at all").toString("base64")}`;

/** The public https address the test front door claims (the ngrok static domain in a real run). */
export const TEST_PUBLIC_URL = "https://harness.example.test";

export const TEST_IDENTITY = {
  name: "test-harness",
  version: "9.9.9",
  repo_url: "https://github.com/example/test-harness",
  harnesses: ["claude-code"],
  models: ["claude-haiku-5-5"],
};

/** Runs the reference desk from its TypeScript source, as the built harness runs `dist/reference-desk/main.js`. */
export const TEST_DESK_COMMAND = [
  process.execPath,
  "--disable-warning=ExperimentalWarning",
  "--import",
  fileURLToPath(new URL("./ts-resolve-hook.mjs", import.meta.url)),
  fileURLToPath(new URL("../src/reference-desk/main.ts", import.meta.url)),
];

export interface TestFrontDoor extends FrontDoor {
  /** Stop and start again on the same state store, as after a crash or restart. */
  restart(overrides?: Partial<FrontDoorOptions>): Promise<TestFrontDoor>;
  logLines: string[];
  stateDir: string;
}

export async function startTestFrontDoor(
  overrides: Partial<FrontDoorOptions> = {},
  dir = mkdtempSync(join(tmpdir(), "seam-a-")),
): Promise<TestFrontDoor> {
  const logLines: string[] = [];
  const options: FrontDoorOptions = {
    secret: TEST_SECRET,
    dbPath: join(dir, "harness.db"),
    identity: TEST_IDENTITY,
    port: 0,
    log: (line) => logLines.push(line),
    connectWorld: createFakeWorld().connect,
    recordsDir: join(dir, "records"),
    commit: "0123456789abcdef0123456789abcdef01234567",
    checkSource: () => null,
    deskCommand: TEST_DESK_COMMAND,
    healthWaitMs: 1000,
    publicUrl: TEST_PUBLIC_URL,
    // Discovery asks two questions and writes a small valid mold; no test calls a real model.
    models: scriptedModels().router,
    // The build stage makes its repository in a temp folder, with real git and a scripted builder.
    repos: new LocalRepos(join(dir, "repos")),
    // Planted bugs have their own tests; the many order tests would pay for them every time.
    plantedBugs: false,
    // The Halden refund behaviour these tests drive lives in the reference desk; built-product tests ask for "built".
    deploy: "reference",
    ...overrides,
  };
  const frontDoor = await startFrontDoor(options);
  let closed = false;
  return {
    ...frontDoor,
    logLines,
    stateDir: dir,
    async close() {
      if (closed) return;
      closed = true;
      await frontDoor.close();
    },
    async restart(next = {}) {
      await frontDoor.close();
      closed = true;
      return startTestFrontDoor({ ...overrides, ...next }, dir);
    },
  };
}

/** Close the front door and delete its state store. */
export async function disposeTestFrontDoor(frontDoor: TestFrontDoor | undefined): Promise<void> {
  if (!frontDoor) return;
  await frontDoor.close();
  rmSync(frontDoor.stateDir, { recursive: true, force: true });
}

/** The headers any MCP client sends with a Streamable HTTP POST. */
export const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

export interface SignOptions {
  secret?: string;
  id?: string;
  timestamp?: Date;
  /** Send no `webhook-signature` header. */
  unsigned?: boolean;
}

export function signHeaders(body: string, opts: SignOptions = {}): Record<string, string> {
  const id = opts.id ?? `msg_${randomUUID()}`;
  const timestamp = opts.timestamp ?? new Date();
  const headers: Record<string, string> = {
    "webhook-id": id,
    "webhook-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
  };
  if (!opts.unsigned) headers["webhook-signature"] = new Webhook(opts.secret ?? TEST_SECRET).sign(id, timestamp, body);
  return headers;
}

/** POST one raw JSON-RPC body to the front door, signed as Sim Hours signs it. */
export async function postSigned(url: string, body: string, opts: SignOptions = {}): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...signHeaders(body, opts) },
    body,
  });
}

let rpcId = 0;
export function toolCallBody(name: string, args: Record<string, unknown> = {}): string {
  rpcId += 1;
  return JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name, arguments: args } });
}

/** An MCP client whose every HTTP request is signed with the given secret. */
export async function connectSignedClient(url: string, secret = TEST_SECRET): Promise<Client> {
  const signedFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "";
    const headers = new Headers(init?.headers);
    for (const [k, v] of Object.entries(signHeaders(body, { secret }))) headers.set(k, v);
    return fetch(input, { ...init, headers });
  };
  const client = new Client({ name: "sim-hours-test", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { fetch: signedFetch }));
  return client;
}

export interface OrderStatus {
  state: string;
  stage?: string;
  note: string;
  release?: string;
}

/** `order_status` as Sim Hours calls it. */
export async function orderStatus(c: Client, orderId: string): Promise<OrderStatus> {
  const result = await c.callTool({ name: "order_status", arguments: { order_id: orderId } });
  if (result.isError) throw new Error(`order_status failed: ${JSON.stringify(result.content)}`);
  return result.structuredContent as unknown as OrderStatus;
}

/** Poll `order_status` until the order reaches the wanted state. */
export async function waitForStatus(
  c: Client,
  orderId: string,
  done: (s: OrderStatus) => boolean,
  timeoutMs = 5000,
): Promise<OrderStatus> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const status = await orderStatus(c, orderId);
    if (done(status)) return status;
    if (Date.now() > until) throw new Error(`order ${orderId} stuck at ${JSON.stringify(status)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
