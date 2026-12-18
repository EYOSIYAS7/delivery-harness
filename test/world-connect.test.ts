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
    expect(world).toBe(client);
    expect(f.calls()).toBe(3);
  });

  it("tries again after a 5xx or 429 from the world", async () => {
    const f = flaky([new Error("Streamable HTTP error: Error POSTing to endpoint (HTTP 503): unavailable"), new Error("HTTP 429 too many requests")]);
    await expect(retryConnect(f.connect, { delaysMs: [1, 1, 1], sleep })(endpoint)).resolves.toBe(client);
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
