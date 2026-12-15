// An in-memory Sim Hours relay for tests: an inbox of items the harness polls, acknowledges and replies to.
import { checkArguments, WorldCallError, type ConnectWorld, type WorldTool } from "../src/world/world-client.js";

export const RELAY_URL = "https://simhours.example.test/api/mcp/relay";
export const RELAY_KEY = "swrelay.v1.test-relay-key-never-logged";

const TOOLS: WorldTool[] = [
  { name: "endpoint_inbox_next", inputSchema: { type: "object", properties: { wait_s: { type: "number" } } } },
  { name: "endpoint_inbox_ack", inputSchema: { type: "object", properties: { message_id: { type: "string" } }, required: ["message_id"] } },
  {
    name: "endpoint_reply",
    inputSchema: {
      type: "object",
      properties: { message_id: { type: "string" }, output: { type: "object" }, error: { type: "object" } },
      required: ["message_id"],
    },
  },
];

export interface RelayReply {
  message_id: string;
  output?: Record<string, unknown>;
  error?: { code: string };
}

export interface FakeRelay {
  connect: ConnectWorld;
  /** Put an item in the inbox (again, to offer a message_id a second time). */
  offer(item: Record<string, unknown>): void;
  replies: RelayReply[];
  acks: string[];
  /** Wait for the reply to a message (the n-th one, counting from 1, when it is answered more than once). */
  replyTo(messageId: string, nth?: number, timeoutMs?: number): Promise<RelayReply>;
  /** Send an item and wait for its reply. */
  ask(item: Record<string, unknown>, timeoutMs?: number): Promise<RelayReply>;
}

export function createFakeRelay(): FakeRelay {
  const inbox: Record<string, unknown>[] = [];
  const replies: RelayReply[] = [];
  const acks: string[] = [];
  let wake: (() => void) | undefined;

  const connect: ConnectWorld = async ({ url, token }) => {
    if (url !== RELAY_URL) throw new Error(`cannot reach relay at ${url}`);
    if (token !== RELAY_KEY) throw new Error("401 unauthorized");
    let closed = false;
    return {
      listTools: async () => TOOLS,
      async call(tool, args) {
        checkArguments(TOOLS, tool, args);
        if (closed) throw new WorldCallError(tool, "connection closed");
        if (tool === "endpoint_inbox_next") {
          const until = Date.now() + Number(args.wait_s ?? 0) * 1000;
          while (inbox.length === 0 && Date.now() < until && !closed) {
            await new Promise<void>((resolve) => {
              wake = resolve;
              setTimeout(resolve, 20);
            });
          }
          return { item: inbox.shift() ?? null };
        }
        if (tool === "endpoint_inbox_ack") {
          acks.push(String(args.message_id));
          return { acked: true };
        }
        const reply: RelayReply = { message_id: String(args.message_id) };
        if (args.output !== undefined) reply.output = args.output as Record<string, unknown>;
        if (args.error !== undefined) reply.error = args.error as { code: string };
        const duplicate = replies.some((r) => r.message_id === reply.message_id);
        replies.push(reply);
        return { status: duplicate ? "duplicate" : "accepted" };
      },
      close: async () => {
        closed = true;
      },
    };
  };

  const replyTo = async (messageId: string, nth = 1, timeoutMs = 10_000) => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const found = replies.filter((r) => r.message_id === messageId)[nth - 1];
      if (found) return found;
      if (Date.now() > until) throw new Error(`no reply ${nth} to ${messageId}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  const offer = (item: Record<string, unknown>) => {
    inbox.push(item);
    wake?.();
  };

  return {
    connect,
    offer,
    replies,
    acks,
    replyTo,
    async ask(item, timeoutMs) {
      offer(item);
      return replyTo(String(item.message_id), 1, timeoutMs);
    },
  };
}
