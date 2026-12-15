import { afterEach, describe, expect, it } from "vitest";
import {
  connectSignedClient,
  disposeTestFrontDoor,
  MCP_HEADERS,
  OTHER_SECRET,
  postSigned,
  TEST_SECRET,
  signHeaders,
  toolCallBody,
  startTestFrontDoor,
  TEST_IDENTITY,
  type TestFrontDoor,
} from "./seam-a.js";
import { frontDoorOptionsFromEnv } from "../src/config.js";

let frontDoor: TestFrontDoor | undefined;
afterEach(async () => {
  await disposeTestFrontDoor(frontDoor);
  frontDoor = undefined;
});

describe("describe", () => {
  it("answers a signed call within 5 s with the Factory contract v1 fields", async () => {
    frontDoor = await startTestFrontDoor();
    const client = await connectSignedClient(frontDoor.url);

    const started = performance.now();
    const result = await client.callTool({ name: "describe", arguments: {} });
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(5000);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      contract_version: "1",
      name: "test-harness",
      version: "9.9.9",
      repo_url: "https://github.com/example/test-harness",
      harnesses: ["claude-code"],
      models: ["claude-haiku-5-5"],
    });
    await client.close();
  });
});

async function expectRefused(response: Response, status: number) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { result?: unknown; error?: unknown };
  expect(body.result).toBeUndefined();
  expect(body.error).toBeDefined();
}

describe("signature verification", () => {

  it("refuses a call with no signature header", async () => {
    frontDoor = await startTestFrontDoor();
    await expectRefused(await postSigned(frontDoor.url, toolCallBody("describe"), { unsigned: true }), 401);
  });

  it("refuses a call with no webhook headers at all", async () => {
    frontDoor = await startTestFrontDoor();
    const response = await fetch(frontDoor.url, {
      method: "POST",
      headers: MCP_HEADERS,
      body: toolCallBody("describe"),
    });
    await expectRefused(response, 401);
  });

  it("refuses a call signed with a different secret", async () => {
    frontDoor = await startTestFrontDoor();
    await expectRefused(await postSigned(frontDoor.url, toolCallBody("describe"), { secret: OTHER_SECRET }), 401);
  });

  it("refuses a call whose body differs from the body that was signed", async () => {
    frontDoor = await startTestFrontDoor();
    const headers = signHeaders(toolCallBody("describe"));
    const response = await fetch(frontDoor.url, {
      method: "POST",
      headers: { ...MCP_HEADERS, ...headers },
      body: toolCallBody("describe", {}),
    });
    await expectRefused(response, 401);
  });

  it("does not let an MCP client holding the wrong secret connect", async () => {
    frontDoor = await startTestFrontDoor();
    await expect(connectSignedClient(frontDoor.url, OTHER_SECRET)).rejects.toThrow();
  });

  it("does not require a bearer token", async () => {
    frontDoor = await startTestFrontDoor();
    const response = await postSigned(frontDoor.url, toolCallBody("describe"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { structuredContent: { contract_version: string } } };
    expect(body.result.structuredContent.contract_version).toBe("1");
  });
});

describe("timestamp window", () => {
  const secondsFromNow = (s: number) => new Date(Date.now() + s * 1000);

  it("refuses a call stamped more than 300 s in the past", async () => {
    frontDoor = await startTestFrontDoor();
    const response = await postSigned(frontDoor.url, toolCallBody("describe"), { timestamp: secondsFromNow(-301) });
    expect(response.status).toBe(401);
  });

  it("refuses a call stamped more than 300 s in the future", async () => {
    frontDoor = await startTestFrontDoor();
    const response = await postSigned(frontDoor.url, toolCallBody("describe"), { timestamp: secondsFromNow(305) });
    expect(response.status).toBe(401);
  });

  it("accepts a call stamped a little under 300 s off", async () => {
    frontDoor = await startTestFrontDoor();
    const late = await postSigned(frontDoor.url, toolCallBody("describe"), { timestamp: secondsFromNow(-290) });
    const early = await postSigned(frontDoor.url, toolCallBody("describe"), { timestamp: secondsFromNow(290) });
    expect(late.status).toBe(200);
    expect(early.status).toBe(200);
  });
});

describe("repeated webhook-id (ADR 0005)", () => {
  it("answers a repeated webhook-id carrying a different body, handling it again (Sim Hours' retries re-sign)", async () => {
    frontDoor = await startTestFrontDoor();
    const first = await postSigned(frontDoor.url, toolCallBody("describe"), { id: "msg_rebody_1" });
    expect(first.status).toBe(200);

    const retry = await postSigned(frontDoor.url, toolCallBody("describe"), { id: "msg_rebody_1" });
    expect(retry.status).toBe(200);
    const body = (await retry.json()) as { result: { structuredContent: { contract_version: string } } };
    expect(body.result.structuredContent.contract_version).toBe("1");
    expect(frontDoor.logLines.some((l) => l.includes("msg_rebody_1") && l.includes("different body"))).toBe(true);
  });

  it("answers a repeated webhook-id with the same body from storage", async () => {
    frontDoor = await startTestFrontDoor();
    const body = toolCallBody("describe");
    const first = await postSigned(frontDoor.url, body, { id: "msg_retry_1" });
    const retry = await postSigned(frontDoor.url, body, { id: "msg_retry_1" });

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(await retry.text()).toBe(await first.text());
  });

  it("answers a retry that arrives while the first attempt is still running with that attempt's result", async () => {
    frontDoor = await startTestFrontDoor();
    const body = toolCallBody("describe");
    const [a, b] = await Promise.all([
      postSigned(frontDoor.url, body, { id: "msg_concurrent_1" }),
      postSigned(frontDoor.url, body, { id: "msg_concurrent_1" }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await b.text()).toBe(await a.text());
  });

  it("keeps webhook-id records across a restart", async () => {
    frontDoor = await startTestFrontDoor();
    const body = toolCallBody("describe");
    const first = await postSigned(frontDoor.url, body, { id: "msg_restart_1" });
    const firstText = await first.text();

    // Restart on the same store, now reporting a different version: a repeat must not be performed again.
    frontDoor = await frontDoor.restart({ identity: { ...TEST_IDENTITY, version: "10.0.0" } });

    const retry = await postSigned(frontDoor.url, body, { id: "msg_restart_1" });
    expect(retry.status).toBe(200);
    expect(await retry.text()).toBe(firstText);
    expect(firstText).toContain("9.9.9");

    // A different body under the same id is handled again (now by 10.0.0), never refused.
    const rebodied = await postSigned(frontDoor.url, toolCallBody("describe"), { id: "msg_restart_1" });
    expect(rebodied.status).toBe(200);

    const fresh = await postSigned(frontDoor.url, toolCallBody("describe"), { id: "msg_restart_2" });
    expect(await fresh.text()).toContain("10.0.0");
  });

  it("does not record a webhook-id from a call that failed verification", async () => {
    frontDoor = await startTestFrontDoor();
    const forged = await postSigned(frontDoor.url, toolCallBody("describe"), {
      id: "msg_forged_1",
      secret: OTHER_SECRET,
    });
    expect(forged.status).toBe(401);

    const genuine = await postSigned(frontDoor.url, toolCallBody("describe"), { id: "msg_forged_1" });
    expect(genuine.status).toBe(200);
  });
});

describe("configuration and secrecy", () => {
  it("starts from the environment and verifies calls with the secret it holds", async () => {
    // The test harness keeps its own temporary state store.
    const { dbPath: _repoStore, ...fromEnv } = frontDoorOptionsFromEnv({
      SIMHOURS_WEBHOOK_SECRET: TEST_SECRET,
      HARNESS_REPO_URL: "https://github.com/example/from-env",
      PORT: "0",
    });
    frontDoor = await startTestFrontDoor(fromEnv);
    const client = await connectSignedClient(frontDoor.url);
    const result = await client.callTool({ name: "describe", arguments: {} });
    expect(result.structuredContent).toMatchObject({
      contract_version: "1",
      repo_url: "https://github.com/example/from-env",
    });
    await client.close();
  });

  it("reads the secret under the name Sim Hours' endpoint card gives, or the older name", () => {
    expect(frontDoorOptionsFromEnv({ SIMHOURS_SIGNING_SECRET: TEST_SECRET }).secret).toBe(TEST_SECRET);
    expect(frontDoorOptionsFromEnv({ SIMHOURS_WEBHOOK_SECRET: TEST_SECRET }).secret).toBe(TEST_SECRET);
  });

  it("refuses to start without a whsec_ secret", async () => {
    expect(() => frontDoorOptionsFromEnv({})).toThrow(/SIMHOURS_SIGNING_SECRET/);
    await expect(startTestFrontDoor({ secret: "not-a-whsec" })).rejects.toThrow(/whsec_/);
  });

  it("never writes the secret to the log", async () => {
    frontDoor = await startTestFrontDoor();
    const body = toolCallBody("describe");
    await postSigned(frontDoor.url, body, { id: "msg_log_1" });
    await postSigned(frontDoor.url, body, { id: "msg_log_1" });
    await postSigned(frontDoor.url, toolCallBody("describe"), { id: "msg_log_1" });
    await postSigned(frontDoor.url, body, { secret: OTHER_SECRET });
    await postSigned(frontDoor.url, body, { timestamp: new Date(Date.now() - 600_000) });

    expect(frontDoor.logLines.length).toBeGreaterThan(0);
    const secretPart = TEST_SECRET.slice("whsec_".length);
    for (const line of frontDoor.logLines) {
      expect(line).not.toContain(secretPart);
      expect(line).not.toContain(Buffer.from(secretPart, "base64").toString("utf8"));
    }
  });
});
