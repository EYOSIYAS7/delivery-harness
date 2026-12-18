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
    name: "report_change_live",
    inputSchema: {
      type: "object",
      properties: { order_id: { type: "string" }, version: { type: "string" }, commit_sha: { type: "string" } },
      required: ["order_id", "version", "commit_sha"],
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
  /**
   * The live desk's services, shaped as the contract-check world's app tools are: tickets, orders, refunds,
   * credits, replies and statuses, each answered in Sim Hours' envelope. Repeats of an idempotency key change nothing.
   */
  desk?: { tickets: Record<string, Record<string, unknown>>; orders: Record<string, Record<string, unknown>> };
  /**
   * The live desk's services shaped as Halden Trail's World Viewer lists them: per-line refunds (refused above
   * the line's remaining) and credits, replacements (refused for lines out of stock), labels, notes, the
   * customer's returns by customer id, and ticket statuses waiting_on_customer / with_person / solved / open.
   */
  halden?: {
    tickets: Record<string, Record<string, unknown>>;
    orders: Record<string, Record<string, unknown>>;
    returns?: Record<string, Array<Record<string, unknown>>>;
    outOfStock?: string[];
    /** Per tool, how many calls answer 503 before the service is back (the help-desk outage). */
    outage?: Record<string, number>;
    /** The live tool list to offer instead of the World Viewer's names (e.g. the graded run's real list). */
    tools?: WorldTool[];
  };
}

const KEY = { type: "string", minLength: 1, maxLength: 200 };
const HALDEN_TOOLS: WorldTool[] = [
  { name: "helpdesk_get_ticket", inputSchema: { type: "object", properties: { ticket_id: { type: "string" } }, required: ["ticket_id"] } },
  { name: "helpdesk_customer_returns", inputSchema: { type: "object", properties: { days: { type: "integer" }, customer: { type: "string" } }, required: ["days", "customer"] } },
  ...(["helpdesk_note", "helpdesk_reply"] as const).map((name) => ({
    name,
    inputSchema: { type: "object", properties: { text: { type: "string" }, ticket_id: { type: "string" }, idempotency_key: KEY }, required: ["text", "ticket_id", "idempotency_key"] },
  })),
  {
    name: "helpdesk_set_ticket_status",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: ["open", "waiting_on_customer", "with_person", "solved"] }, ticket_id: { type: "string" }, idempotency_key: KEY },
      required: ["status", "ticket_id", "idempotency_key"],
    },
  },
  { name: "payments_get_order", inputSchema: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] } },
  {
    name: "payments_refund_line",
    inputSchema: {
      type: "object",
      properties: { amount: { type: "integer" }, reason: { type: "string" }, line_id: { type: "string" }, order_id: { type: "string" }, idempotency_key: KEY },
      required: ["amount", "reason", "line_id", "order_id", "idempotency_key"],
    },
  },
  {
    name: "payments_credit_line",
    inputSchema: {
      type: "object",
      properties: { amount: { type: "integer" }, reason: { type: "string" }, line_id: { type: "string" }, customer: { type: "string" }, order_id: { type: "string" }, idempotency_key: KEY },
      required: ["amount", "reason", "line_id", "customer", "order_id", "idempotency_key"],
    },
  },
  {
    name: "payments_replacement",
    inputSchema: { type: "object", properties: { line_id: { type: "string" }, order_id: { type: "string" }, idempotency_key: KEY }, required: ["line_id", "order_id", "idempotency_key"] },
  },
  {
    name: "payments_label",
    inputSchema: {
      type: "object",
      properties: { free: { type: "boolean" }, line_id: { type: "string" }, order_id: { type: "string" }, idempotency_key: KEY },
      required: ["free", "line_id", "order_id", "idempotency_key"],
    },
  },
  {
    name: "teamchat_request_approval",
    inputSchema: {
      type: "object",
      properties: { amount: { type: "integer" }, reason: { type: "string" }, channel: { type: "string" }, subject: { type: "string" }, idempotency_key: KEY },
      required: ["amount", "reason", "channel", "subject", "idempotency_key"],
    },
  },
];

const DESK_TOOLS: WorldTool[] = [
  { name: "helpdesk_get_ticket", inputSchema: { type: "object", properties: { ticket_id: { type: "string" } }, required: ["ticket_id"] } },
  { name: "payments_get", inputSchema: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] } },
  ...(["payments_refund", "payments_issue_credit"] as const).map((name) => ({
    name,
    inputSchema: {
      type: "object",
      properties: { order_id: { type: "string" }, amount: { type: "integer" }, reason: { type: "string" }, idempotency_key: KEY },
      required: ["amount", "idempotency_key", "order_id", "reason"],
    },
  })),
  {
    name: "helpdesk_reply",
    inputSchema: { type: "object", properties: { ticket_id: { type: "string" }, text: { type: "string" }, idempotency_key: KEY }, required: ["idempotency_key", "text", "ticket_id"] },
  },
  {
    name: "teamchat_request_approval",
    inputSchema: {
      type: "object",
      properties: { channel: { type: "string" }, subject: { type: "string" }, amount: { type: "integer" }, reason: { type: "string" }, idempotency_key: KEY },
      required: ["amount", "channel", "idempotency_key", "reason", "subject"],
    },
  },
  {
    name: "helpdesk_set_status",
    inputSchema: {
      type: "object",
      properties: { ticket_id: { type: "string" }, status: { type: "string", enum: ["open", "pending", "solved", "closed"] }, idempotency_key: KEY },
      required: ["idempotency_key", "status", "ticket_id"],
    },
  },
];

export interface FakeWorld {
  connect: ConnectWorld;
  /** Every connection made, with the token it carried. */
  connections: Array<{ url: string; token: string }>;
  calls: WorldCall[];
  questions(): Array<{ persona_id: string; question: string; token: string }>;
  /** The calls made to one tool, in order. */
  callsTo(tool: string): WorldCall[];
  /** State-changing desk calls the world acted on (a repeated key is not counted again), by tool. */
  effects: Array<{ tool: string; args: Record<string, unknown> }>;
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
  const haldenTools = options.halden?.tools ?? HALDEN_TOOLS;
  const extra = options.halden ? haldenTools : options.desk ? DESK_TOOLS : [];
  const tools = [...TOOLS.filter((t) => !extra.some((e) => e.name === t.name)), ...extra].filter((t) => !options.withoutTools?.includes(t.name));
  const effects: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const deskKeys = new Map<string, unknown>();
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
            ok: true,
            data: {
              run: { phase: { id: "order" } },
              scenario: { id: "halden-trail", instruction_md: "Halden Trail returns desk (practice)." },
              personas: ["rosa", "tomas", "ivy", "sam"].map((id) => ({ id, display_name: id, role: "", suggested_questions: [] })),
            },
          };
        }
        if (tool === "policy_list") return { pages: [{ page_id: "returns", title: "Returns policy", updated: "2026-11-01" }] };
        if (tool === "practice_reset") {
          if (token !== FACTORY_TOKEN) throw new WorldCallError(tool, "practice_reset takes the factory token");
          for (const key of [...posts.keys()]) if (key.startsWith(`${token}|`)) posts.delete(key);
          return { ok: true };
        }
        if (options.halden && haldenTools.some((t) => t.name === tool)) {
          if (token !== APP_TOKEN) throw new WorldCallError(tool, "the live services take the app token");
          const h = options.halden;
          const ok = (response: unknown, replayed = false) => ({ ok: true, data: { status: "ok", replayed, response, tool }, error: null });
          const err = (code: string) => ({ ok: true, data: { status: "error", replayed: false, response: { error: code }, tool }, error: null });
          if ((h.outage?.[tool] ?? 0) > 0) {
            h.outage![tool]! -= 1;
            return { ok: false, data: null, error: { code: "service_unavailable", status: 503, message: "help desk is down" } };
          }
          if (tool === "helpdesk_get_ticket") return h.tickets[String(args.ticket_id)] ? ok(h.tickets[String(args.ticket_id)]) : err("ticket_not_found");
          if (tool === "payments_get_order") return h.orders[String(args.order_id)] ? ok(h.orders[String(args.order_id)]) : err("order_not_found");
          if (tool === "helpdesk_customer_returns") return ok({ customer: args.customer, days: args.days, returns: h.returns?.[String(args.customer)] ?? [] });
          const key = `${tool}|${String(args.idempotency_key)}`;
          if (deskKeys.has(key)) return ok(deskKeys.get(key), true);
          if (tool === "payments_refund_line" || tool === "payments_refund") {
            type Line = { line_id: string; remaining: number };
            const raw = h.orders[String(args.order_id)] as { order?: unknown };
            // Halden Trail's real answer wraps the order and keys its lines (SHIP among them) by line id.
            const order = (raw.order ?? raw) as { lines: Line[] | Record<string, Line>; shipping?: Line };
            const lines = Array.isArray(order.lines) ? order.lines : Object.values(order.lines);
            const line = [...lines, ...(order.shipping ? [order.shipping] : [])].find((l) => l.line_id === args.line_id);
            if (!line) return err("line_not_found");
            if (Number(args.amount) > line.remaining) return err("exceeds_remaining");
            line.remaining -= Number(args.amount);
          }
          if (tool === "payments_replacement" && h.outOfStock?.includes(`${String(args.order_id)}/${String(args.line_id)}`)) return err("out_of_stock");
          if (tool === "teamchat_request_approval" && args.channel !== "refund-approvals") return err("channel_unknown");
          const result = tool === "teamchat_request_approval" ? { approval_id: `apr_${effects.length + 1}` } : { id: `${tool}_${effects.length + 1}` };
          deskKeys.set(key, result);
          effects.push({ tool, args });
          return ok(result);
        }
        if (options.desk && DESK_TOOLS.some((t) => t.name === tool)) {
          if (token !== APP_TOKEN) throw new WorldCallError(tool, "the live services take the app token");
          const envelope = (response: unknown, replayed = false) => ({ ok: true, data: { status: "ok", replayed, response, tool }, error: null });
          if (tool === "helpdesk_get_ticket") {
            const ticket = options.desk.tickets[String(args.ticket_id)];
            return ticket ? envelope(ticket) : { ok: true, data: { status: "error", replayed: false, response: { error: "ticket_not_found" }, tool }, error: null };
          }
          if (tool === "payments_get") {
            const order = options.desk.orders[String(args.order_id)];
            return order ? envelope(order) : { ok: true, data: { status: "error", replayed: false, response: { error: "order_not_found" }, tool }, error: null };
          }
          if (tool === "teamchat_request_approval" && args.channel !== "refund-approvals") {
            return { ok: true, data: { status: "error", replayed: false, response: { error: "channel_unknown" }, tool }, error: null };
          }
          const key = `${tool}|${String(args.idempotency_key)}`;
          if (deskKeys.has(key)) return envelope(deskKeys.get(key), true);
          const result = tool === "teamchat_request_approval" ? { approval_id: `apr_${effects.length + 1}`, status: "pending" } : { id: `${tool}_${effects.length + 1}` };
          deskKeys.set(key, result);
          effects.push({ tool, args });
          return envelope(result);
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
    effects,
  };
}

/** A latch a persona script can wait on, to hold discovery mid-way. */
export function latch(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}
