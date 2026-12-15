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
}

export interface FakeWorld {
  connect: ConnectWorld;
  calls: WorldCall[];
  questions(): Array<{ persona_id: string; question: string; token: string }>;
}

export function createFakeWorld(options: FakeWorldOptions = {}): FakeWorld {
  const calls: WorldCall[] = [];
  const connect: ConnectWorld = async ({ url, token }) => {
    if (options.unreachable || url !== WORLD_URL) throw new Error(`cannot reach world at ${url}`);
    return {
      listTools: async () => TOOLS,
      async call(tool, args) {
        checkArguments(TOOLS, tool, args);
        calls.push({ token, tool, args });
        if (tool === "ask_person") {
          if (token !== FACTORY_TOKEN) throw new WorldCallError(tool, "ask_person takes the factory token");
          const question = String(args.question);
          if (question.length > 500) throw new WorldCallError(tool, "question longer than 500 characters");
          const persona = String(args.persona_id);
          const script = options.personas?.[persona];
          return { answer: script ? await script(question) : `${persona} has nothing to add.` };
        }
        if (tool === "view") return { virtual_now: "2026-12-14T09:00:00Z", people: ["rosa", "tomas", "ivy", "sam"] };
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
  };
}

/** A latch a persona script can wait on, to hold discovery mid-way. */
export function latch(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}
