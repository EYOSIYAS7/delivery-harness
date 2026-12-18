import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/**
 * The world client: the single adapter for every call the harness makes to the world
 * (`view`, `ask_person`, `mark_build_complete`, `report_change_live`, the scenario services,
 * `practice_reset`). Tool input schemas are read from `tools/list` at run time, not hard-coded.
 * The fake world in the tests implements this same interface.
 */
export interface WorldClient {
  /** The world's tools as `tools/list` gives them. */
  listTools(): Promise<WorldTool[]>;
  /** Call one tool; answers its structured result (or its text, parsed as JSON when it is JSON). */
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export interface WorldTool {
  name: string;
  inputSchema: { type?: string; properties?: Record<string, unknown>; required?: string[] };
}

/** Which world, and which of its two tokens: factory (practice services) or app (live services). */
export interface WorldEndpoint {
  url: string;
  token: string;
}

export type ConnectWorld = (endpoint: WorldEndpoint) => Promise<WorldClient>;

/** A world call that failed. The message never carries a token. */
export class WorldCallError extends Error {
  constructor(
    readonly tool: string,
    message: string,
  ) {
    super(`world tool ${tool}: ${message}`);
    this.name = "WorldCallError";
  }
}

/**
 * Check a call against the tool's schema from `tools/list`: the tool exists and every
 * required argument is present. Shared by the real client and the fake world.
 */
export function checkArguments(tools: readonly WorldTool[], tool: string, args: Record<string, unknown>): void {
  const found = tools.find((t) => t.name === tool);
  if (!found) throw new WorldCallError(tool, "the world offers no such tool");
  const missing = (found.inputSchema.required ?? []).filter((key) => args[key] === undefined);
  if (missing.length > 0) throw new WorldCallError(tool, `missing required argument(s): ${missing.join(", ")}`);
}

/**
 * The real world client: an MCP client over Streamable HTTP. The token is sent as a bearer
 * token on every request (assumed: the world's auth scheme is not published yet).
 */
export const connectMcpWorld: ConnectWorld = async ({ url, token }) => {
  const client = new Client({ name: "delivery-harness", version: "0.1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );

  let tools: WorldTool[] | undefined;
  const listTools = async (): Promise<WorldTool[]> => {
    if (!tools) {
      const listed = await client.listTools();
      tools = listed.tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema as WorldTool["inputSchema"] }));
    }
    return tools;
  };

  return {
    listTools,
    async call(tool, args) {
      checkArguments(await listTools(), tool, args);
      const result = await client.callTool({ name: tool, arguments: args });
      const text = Array.isArray(result.content)
        ? result.content
            .filter((c): c is { type: "text"; text: string } => c.type === "text")
            .map((c) => c.text)
            .join("\n")
        : "";
      if (result.isError) throw new WorldCallError(tool, text || "the world answered with an error");
      if (result.structuredContent !== undefined) return result.structuredContent;
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    },
    close: () => client.close(),
  };
};

/** A failure worth trying again: the network, a timeout, a 5xx or a 429. A refusal (401, 403, 404) is not. */
function temporary(err: unknown): boolean {
  const code = (err as { code?: unknown; cause?: { code?: unknown } } | null)?.code ?? (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  const text = `${err instanceof Error ? err.message : String(err)} ${typeof code === "string" ? code : ""}`;
  if (/\b(401|403|404)\b/.test(text)) return false;
  return /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|socket hang up|timed? ?out|\b(5\d\d|429)\b/i.test(text);
}

/**
 * A world connection that tries again on a temporary failure (found on contract-check attempt 6: one "fetch failed"
 * while connecting ended the whole order before discovery). Connecting only opens the MCP session, so it is safe to repeat.
 */
export function retryConnect(connect: ConnectWorld, options: { delaysMs?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {}): ConnectWorld {
  const delays = options.delaysMs ?? [1_000, 3_000, 9_000];
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return async (endpoint) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await connect(endpoint);
      } catch (err) {
        if (attempt >= delays.length || !temporary(err)) throw err;
        await sleep(delays[attempt]!);
      }
    }
  };
}
