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
  { name: "policy_list", inputSchema: { type: "object", properties: {} } },
  {
    name: "payments_find_orders",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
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

/** The practice customer the smoke test can look up orders with. */
export const PRACTICE_CUSTOMER = "cus_pat";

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
  /** Tools this world does not offer (left out of its tool list, and refused when called). */
  withoutTools?: string[];
  /**
   * Team chat answers in Sim Hours' envelope, `{ ok, data: { status, replayed, response }, error }`, as the
   * real world does, with only these channels known (others answer `channel_unknown` inside the envelope).
   */
  simHoursTeamchat?: { channels: string[] };
}

export interface FakeWorld {
  connect: ConnectWorld;
  /** Every connection made, with the token it carried. */
  connections: Array<{ url: string; token: string }>;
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

export function createFakeWorld(options: FakeWorldOptions = {}): FakeWorld {
  const tools = TOOLS.filter((t) => !options.withoutTools?.includes(t.name));
  const calls: WorldCall[] = [];
  const connections: Array<{ url: string; token: string }> = [];
  // Team chat posts by idempotency key, per token (practice and live copies are separate).
  const posts = new Map<string, { message_id: string }>();
  let nextMessage = 1;
  const connect: ConnectWorld = async ({ url, token }) => {
    connections.push({ url, token });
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
        if (tool === "view") {
          return {
            brief: "Halden Trail returns desk (practice).",
            people: ["rosa", "tomas", "ivy", "sam"].map((id) => ({ id, display_name: id, role: "", suggested_questions: [] })),
            virtual_now: "2026-12-13T23:00:00Z",
            phase: "order",
          };
        }
        if (tool === "policy_list") return { pages: [{ page_id: "returns", title: "Returns policy", updated: "2026-11-01" }] };
        if (tool === "practice_reset") {
          if (token !== FACTORY_TOKEN) throw new WorldCallError(tool, "practice_reset takes the factory token");
          for (const key of [...posts.keys()]) if (key.startsWith(`${token}|`)) posts.delete(key);
          return { ok: true };
        }
        if (tool === "payments_find_orders") return { order_ids: args.query === PRACTICE_CUSTOMER ? [PRACTICE_ORDER.order_id] : [] };
        if (tool === "payments_get_order") {
          if (args.order_id !== PRACTICE_ORDER.order_id) throw new WorldCallError(tool, `no order ${String(args.order_id)}`);
          return PRACTICE_ORDER;
        }
        if (tool === "teamchat_post" && options.simHoursTeamchat) {
          const key = `${token}|${String(args.idempotency_key)}`;
          const replayed = posts.has(key) && !options.ignoresIdempotencyKeys;
          if (!replayed) posts.set(key, { message_id: `msg_${nextMessage++}` });
          const response = options.simHoursTeamchat.channels.includes(String(args.channel))
            ? posts.get(key)!
            : { error: "channel_unknown" };
          const status = "error" in response ? "error" : "ok";
          return { ok: true, data: { status, replayed, response, tool }, error: null, grade: null };
        }
        if (tool === "teamchat_post") {
          if (String(args.channel).startsWith("#")) throw new WorldCallError(tool, "channel_unknown");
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
    connections,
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
