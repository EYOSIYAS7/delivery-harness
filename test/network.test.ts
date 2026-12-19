// Found on contract-check attempt 10: about 1 in 15 connections to Sim Hours took ~19 s to open (lost SYNs), and
// Node's fetch gives up connecting after 10 s, so polls and world calls failed with UND_ERR_CONNECT_TIMEOUT.
import { createServer } from "node:http";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterEach, describe, expect, it } from "vitest";
import { patientConnections } from "../src/network.js";

describe("patientConnections", () => {
  const before = getGlobalDispatcher();
  afterEach(() => setGlobalDispatcher(before));

  it("makes every fetch in the process wait up to the given time to connect, and fetch still works", async () => {
    const agent = patientConnections(30_000);
    expect(getGlobalDispatcher()).toBe(agent);
    expect(patientConnections.lastConnectTimeoutMs).toBe(30_000);
    const server = createServer((_, res) => res.end("ok")).listen(0);
    await new Promise((r) => server.once("listening", r));
    const port = (server.address() as { port: number }).port;
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");
    server.close();
    await agent.close();
  });
});
