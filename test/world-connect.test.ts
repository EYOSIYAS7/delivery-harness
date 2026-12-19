import { describe, expect, it } from "vitest";
import { retryConnect, type ConnectWorld, type WorldClient } from "../src/world/world-client.js";

const client = { listTools: async () => [], call: async () => ({}), close: async () => {} } as unknown as WorldClient;
const endpoint = { url: "https://world.example/api/mcp", token: "t" };

/** A connect that fails with each error in turn, then answers. */
function flaky(errors: unknown[]): { connect: ConnectWorld; calls: () => number } {
  let n = 0;
  return {
    connect: async () => {
      const err = errors[n++];
      if (err) throw err;
      return client;
    },
    calls: () => n,
  };
}

describe("connecting to the world (found on contract-check attempt 6: one 'fetch failed' ended the order)", () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };

  it("tries again after a network failure and connects", async () => {
    const f = flaky([new TypeError("fetch failed"), Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })]);
    const world = await retryConnect(f.connect, { delaysMs: [10, 20, 40], sleep })(endpoint);
    expect(world.listTools).toBeTypeOf("function");
    expect(f.calls()).toBe(3);
  });

  it("tries again after a 5xx or 429 from the world", async () => {
    const f = flaky([new Error("Streamable HTTP error: Error POSTing to endpoint (HTTP 503): unavailable"), new Error("HTTP 429 too many requests")]);
    await expect(retryConnect(f.connect, { delaysMs: [1, 1, 1], sleep })(endpoint)).resolves.toHaveProperty("call");
  });

  it("gives up after its tries and throws the last failure", async () => {
    const f = flaky([new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed")]);
    await expect(retryConnect(f.connect, { delaysMs: [1, 1, 1], sleep })(endpoint)).rejects.toThrow(/fetch failed/);
    expect(f.calls()).toBe(4);
  });

  it("never retries a refusal such as a bad token", async () => {
    const f = flaky([new Error("Streamable HTTP error: Error POSTing to endpoint (HTTP 401): unauthorized")]);
    await expect(retryConnect(f.connect, { delaysMs: [1, 1, 1], sleep })(endpoint)).rejects.toThrow(/401/);
    expect(f.calls()).toBe(1);
  });
});

describe("a busy world (found on Larkspur attempt 1: Sim Hours answered 'server is busy' and view failed with 'MCP error 0: ')", () => {
  const sleep = async () => {};

  /** A client whose calls fail with each error in turn, then answer; counts the calls of each kind. */
  function busyClient(errors: unknown[]) {
    let n = 0;
    const counts = { listTools: 0, call: 0 };
    const next = <T>(value: T): T => {
      const err = errors[n++];
      if (err) throw err;
      return value;
    };
    const inner: WorldClient = {
      listTools: async () => { counts.listTools += 1; return next([{ name: "view", inputSchema: {} }]); },
      call: async () => { counts.call += 1; return next({ ok: true }); },
      close: async () => {},
    };
    return { inner, counts };
  }
  const connected = (inner: WorldClient) => retryConnect(async () => inner, { delaysMs: [1], busyDelaysMs: [1, 1, 1], sleep })(endpoint);

  it("asks again when the world says it is busy, and answers", async () => {
    const { inner, counts } = busyClient([
      new Error("MCP error 0: "),
      new Error('Streamable HTTP error: Error POSTing to endpoint: {"error": {"code": "service_unavailable", "message": "server is busy; retry shortly"}}'),
    ]);
    await expect((await connected(inner)).call("view", {})).resolves.toEqual({ ok: true });
    expect(counts.call).toBe(3);
  });

  it("lists the tools again when the world is busy", async () => {
    const { inner, counts } = busyClient([Object.assign(new Error("Streamable HTTP error: Error POSTing to endpoint: busy"), { code: 503 })]);
    await expect((await connected(inner)).listTools()).resolves.toHaveLength(1);
    expect(counts.listTools).toBe(2);
  });

  it("gives up after its tries and throws the last busy answer", async () => {
    const { inner, counts } = busyClient([new Error("MCP error 0: "), new Error("MCP error 0: "), new Error("MCP error 0: "), new Error("MCP error 0: ")]);
    await expect((await connected(inner)).call("view", {})).rejects.toThrow(/MCP error 0/);
    expect(counts.call).toBe(4);
  });

  it("never repeats a call that failed for another reason: the world may have acted on it", async () => {
    const { inner, counts } = busyClient([new TypeError("fetch failed")]);
    await expect((await connected(inner)).call("mark_build_complete", {})).rejects.toThrow(/fetch failed/);
    expect(counts.call).toBe(1);
  });

  it("never repeats a tool's own error answer", async () => {
    const { inner, counts } = busyClient([new Error("world tool payments_refund: exceeds_remaining")]);
    await expect((await connected(inner)).call("payments_refund", {})).rejects.toThrow(/exceeds_remaining/);
    expect(counts.call).toBe(1);
  });
});
