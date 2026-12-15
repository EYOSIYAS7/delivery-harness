// The in-memory fake world for Seam A: implements the world client interface,
// answers as scripted personas, and records every call with the token it carried.
import { checkArguments, WorldCallError, type ConnectWorld, type WorldTool } from "../src/world/world-client.js";

export const FACTORY_TOKEN = "factory-token-for-tests";
export const APP_TOKEN = "app-token-for-tests";
export const WORLD_URL = "https://world.example.test/mcp";

export interface WorldCall {
  token: string;
  tool: string;
  args: Record<string, unknown>;
}

const TOOLS: WorldTool[] = [
  { name: "view", inputSchema: { type: "object", properties: {} } },
  {
    name: "ask_person",
    inputSchema: {
      type: "object",
      properties: { persona_id: { type: "string" }, question: { type: "string", maxLength: 500 } },
      required: ["persona_id", "question"],
    },
  },
  { name: "practice_reset", inputSchema: { type: "object", properties: {} } },
  { name: "payments_find_orders", inputSchema: { type: "object", properties: { email: { type: "string" } } } },
  {
    name: "payments_get_order",
    inputSchema: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] },
  },
  {
    name: "teamchat_post",
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string" }, text: { type: "string" }, idempotency_key: { type: "string" } },
      required: ["channel", "text", "idempotency_key"],
    },
  },
  {
    name: "mark_build_complete",
    inputSchema: {
      type: "object",
      properties: { order_id: { type: "string" }, release: { type: "object" } },
      required: ["order_id", "release"],
    },
  },
];

export type PersonaScript = (question: string) => string | Promise<string>;

export interface FakeWorldOptions {
  /** Scripted answers per persona; a persona without one gives a stock answer. */
  personas?: Record<string, PersonaScript>;
  /** When set, connecting fails as an unreachable world would. */
  unreachable?: boolean;
  /** Tools that answer with this error (the call is still recorded). */
  failing?: Record<string, string>;
  /** A broken practice copy: a repeated idempotency key is acted on again. */
  ignoresIdempotencyKeys?: boolean;
  /** Team chat answers `{ ok: true }` with no post id, so a repeat cannot be told from a new post. */
  postsWithoutIds?: boolean;
  /** `mark_build_complete` takes the release record's fields at the top level, as the brief lists them. */
  flatReleaseRecord?: boolean;
}

export interface FakeWorld {
  connect: ConnectWorld;
  calls: WorldCall[];
  questions(): Array<{ persona_id: string; question: string; token: string }>;
  /** The calls made to one tool, in order. */
  callsTo(tool: string): WorldCall[];
}

/** The practice copy's one order, as `payments_get_order` reports it (field names assumed). */
export const PRACTICE_ORDER = {
  order_id: "HT-1001",
  customer_email: "pat@example.com",
  gift: false,
  delivered_on: "2026-12-01",
  shipping_fee_cents: 0,
  open_dispute: false,
  lines: [{ line_id: "L1", name: "Rain jacket", price_paid_cents: 18000, final_sale: false, refunded_cents: 0 }],
};

const FLAT_MARK_BUILD_COMPLETE: WorldTool = {
  name: "mark_build_complete",
  inputSchema: {
    type: "object",
    properties: {
      product_id: { type: "string" },
      version: { type: "string" },
      repo_url: { type: "string" },
      commit_sha: { type: "string" },
      image_digest: { type: "string" },
      notes: { type: "string" },
    },
    required: ["product_id", "version", "repo_url", "commit_sha", "notes"],
  },
};

export function createFakeWorld(options: FakeWorldOptions = {}): FakeWorld {
  const tools = options.flatReleaseRecord
    ? TOOLS.map((t) => (t.name === "mark_build_complete" ? FLAT_MARK_BUILD_COMPLETE : t))
    : TOOLS;
  const calls: WorldCall[] = [];
  // Team chat posts by idempotency key, per token (practice and live copies are separate).
  const posts = new Map<string, { message_id: string }>();
  let nextMessage = 1;
  const connect: ConnectWorld = async ({ url, token }) => {
    if (options.unreachable || url !== WORLD_URL) throw new Error(`cannot reach world at ${url}`);
    return {
      listTools: async () => tools,
      async call(tool, args) {
        checkArguments(tools, tool, args);
        calls.push({ token, tool, args });
        const failure = options.failing?.[tool];
        if (failure !== undefined) throw new WorldCallError(tool, failure);
        if (tool === "ask_person") {
          if (token !== FACTORY_TOKEN) throw new WorldCallError(tool, "ask_person takes the factory token");
          const question = String(args.question);
          if (question.length > 500) throw new WorldCallError(tool, "question longer than 500 characters");
          const persona = String(args.persona_id);
          const script = options.personas?.[persona];
          return { answer: script ? await script(question) : `${persona} has nothing to add.` };
        }
        if (tool === "view") return { virtual_now: "2026-12-14T09:00:00Z", people: ["rosa", "tomas", "ivy", "sam"] };
        if (tool === "practice_reset") {
          if (token !== FACTORY_TOKEN) throw new WorldCallError(tool, "practice_reset takes the factory token");
          for (const key of [...posts.keys()]) if (key.startsWith(`${token}|`)) posts.delete(key);
          return { ok: true };
        }
        if (tool === "payments_find_orders") return { orders: [{ order_id: PRACTICE_ORDER.order_id }] };
        if (tool === "payments_get_order") {
          if (args.order_id !== PRACTICE_ORDER.order_id) throw new WorldCallError(tool, `no order ${String(args.order_id)}`);
          return PRACTICE_ORDER;
        }
        if (tool === "teamchat_post") {
          const key = `${token}|${String(args.idempotency_key)}`;
          const known = posts.get(key);
          if (known && !options.ignoresIdempotencyKeys) return options.postsWithoutIds ? { ok: true } : known;
          const post = { message_id: `msg_${nextMessage++}` };
          posts.set(key, post);
          return options.postsWithoutIds ? { ok: true } : post;
        }
        return { ok: true };
      },
      close: async () => {},
    };
  };
  return {
    connect,
    calls,
    questions: () =>
      calls
        .filter((c) => c.tool === "ask_person")
        .map((c) => ({ persona_id: String(c.args.persona_id), question: String(c.args.question), token: c.token })),
    callsTo: (tool) => calls.filter((c) => c.tool === tool),
  };
}

/** A latch a persona script can wait on, to hold discovery mid-way. */
export function latch(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}
