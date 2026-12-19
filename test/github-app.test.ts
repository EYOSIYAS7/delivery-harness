// The harness's GitHub App (issue 05): it signs in as the app, creates product repositories in the
// organization, opens issues, and pushes with a token that never reaches argv, disk or a log.
import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appJwt, GitHubApp, type RunGit } from "../src/github/github-app.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const b64url = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

describe("the app's JWT", () => {
  it("is RS256-signed by the app's key, issued by the app id, back-dated a minute and valid under ten", () => {
    const jwt = appJwt("628001", privateKey, new Date("2026-12-18T12:00:00Z"));
    const [header, payload, signature] = jwt.split(".");
    expect(b64url(header!)).toEqual({ alg: "RS256", typ: "JWT" });
    const now = Date.parse("2026-12-18T12:00:00Z") / 1000;
    expect(b64url(payload!)).toEqual({ iss: "628001", iat: now - 60, exp: now + 540 });
    const verify = createVerify("RSA-SHA256");
    verify.update(`${header}.${payload}`);
    expect(verify.verify(publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
  });
});

interface Call {
  method: string;
  path: string;
  auth: string | null;
  body: unknown;
}

/** A fake GitHub API: routes by "METHOD /path", records every call. */
function fakeGitHub(routes: Record<string, (body: unknown, call: Call) => [number, unknown]>) {
  const calls: Call[] = [];
  const doFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? "GET",
      path: decodeURIComponent(url.pathname) + url.search,
      auth: new Headers(init?.headers).get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${decodeURIComponent(url.pathname)}`] ?? routes[`${call.method} ${call.path}`];
    if (!handler) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    const [status, body] = handler(call.body, call);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  };
  return { calls, fetch: doFetch };
}

const tokenRoute = (token = "ghs_installation", expiresAt = "2026-12-18T13:00:00Z") => ({
  "POST /app/installations/194001/access_tokens": () => [201, { token, expires_at: expiresAt }] as [number, unknown],
});

function makeApp(routes: Record<string, (body: unknown, call: Call) => [number, unknown]>, extra: Partial<ConstructorParameters<typeof GitHubApp>[0]> = {}) {
  const gh = fakeGitHub({ ...tokenRoute(), ...routes });
  let now = new Date("2026-12-18T12:00:00Z");
  const app = new GitHubApp({
    appId: "628001",
    installationId: "194001",
    privateKey,
    org: "eyosiyas-factory",
    fetch: gh.fetch,
    now: () => now,
    ...extra,
  });
  return { app, gh, setNow: (d: string) => (now = new Date(d)) };
}

describe("the installation token", () => {
  it("is fetched with the JWT, then reused until five minutes before it expires", async () => {
    let issued = 0;
    const { app, gh, setNow } = makeApp({
      "POST /app/installations/194001/access_tokens": () => [201, { token: `ghs_${++issued}`, expires_at: "2026-12-18T13:00:00Z" }],
      "GET /repos/eyosiyas-factory/larkspur-pantry": () => [200, { full_name: "eyosiyas-factory/larkspur-pantry", html_url: "h", clone_url: "c" }],
    });
    await app.ensureRepo("larkspur-pantry");
    await app.ensureRepo("larkspur-pantry");
    expect(issued).toBe(1);
    expect(gh.calls[0]!.auth).toMatch(/^Bearer ey/);
    expect(gh.calls[1]!.auth).toBe("Bearer ghs_1");
    setNow("2026-12-18T12:56:00Z");
    await app.ensureRepo("larkspur-pantry");
    expect(issued).toBe(2);
  });
});

describe("product repositories", () => {
  it("creates a public repository in the organization when it does not exist", async () => {
    const { app, gh } = makeApp({
      "POST /orgs/eyosiyas-factory/repos": (body) => [201, { full_name: "eyosiyas-factory/larkspur-pantry", html_url: "https://github.com/eyosiyas-factory/larkspur-pantry", clone_url: "https://github.com/eyosiyas-factory/larkspur-pantry.git", body }],
    });
    const repo = await app.ensureRepo("larkspur-pantry", "Larkspur Pantry box desk, built by the delivery harness");
    expect(repo).toEqual({ fullName: "eyosiyas-factory/larkspur-pantry", htmlUrl: "https://github.com/eyosiyas-factory/larkspur-pantry", cloneUrl: "https://github.com/eyosiyas-factory/larkspur-pantry.git", created: true });
    expect(gh.calls.find((c) => c.method === "POST" && c.path === "/orgs/eyosiyas-factory/repos")!.body).toEqual({
      name: "larkspur-pantry",
      description: "Larkspur Pantry box desk, built by the delivery harness",
      private: false,
      has_issues: true,
      has_wiki: false,
      auto_init: false,
    });
  });

  it("answers an existing repository without creating it again", async () => {
    const { app, gh } = makeApp({
      "GET /repos/eyosiyas-factory/halden-trail": () => [200, { full_name: "eyosiyas-factory/halden-trail", html_url: "h", clone_url: "c" }],
    });
    expect(await app.ensureRepo("halden-trail")).toMatchObject({ created: false });
    expect(gh.calls.some((c) => c.method === "POST" && c.path.startsWith("/orgs/"))).toBe(false);
  });

  it("names GitHub's status and message on a refusal, and never the token", async () => {
    const { app } = makeApp({ "POST /orgs/eyosiyas-factory/repos": () => [403, { message: "Resource not accessible by integration" }] });
    const err = await app.ensureRepo("x").catch((e: Error) => e);
    expect(String(err)).toMatch(/403.*Resource not accessible by integration/);
    expect(String(err)).not.toContain("ghs_installation");
  });
});

describe("issues", () => {
  it("opens an issue, or answers the one already open with that title (a retried stage opens no second)", async () => {
    let created = 0;
    const { app } = makeApp({
      "GET /repos/eyosiyas-factory/larkspur-pantry/issues": () => [200, [{ number: 1, title: "Skip and pause", html_url: "u1", state: "open" }]],
      "POST /repos/eyosiyas-factory/larkspur-pantry/issues": (body) => [201, { number: 2 + created++, title: (body as { title: string }).title, html_url: "u2", state: "open" }],
    });
    expect(await app.ensureIssue("larkspur-pantry", { title: "Skip and pause", body: "b" })).toEqual({ number: 1, url: "u1", created: false });
    expect(await app.ensureIssue("larkspur-pantry", { title: "Refunds and credits", body: "b", labels: ["harness"] })).toEqual({ number: 2, url: "u2", created: true });
    expect(created).toBe(1);
  });

  it("closes an issue with a comment naming the commit", async () => {
    const { app, gh } = makeApp({
      "POST /repos/eyosiyas-factory/larkspur-pantry/issues/2/comments": () => [201, {}],
      "PATCH /repos/eyosiyas-factory/larkspur-pantry/issues/2": () => [200, {}],
    });
    await app.closeIssue("larkspur-pantry", 2, "Done in abc1234, run 01a2.");
    expect(gh.calls.map((c) => `${c.method} ${c.path}`)).toContain("PATCH /repos/eyosiyas-factory/larkspur-pantry/issues/2");
    expect(gh.calls.find((c) => c.method === "PATCH")!.body).toEqual({ state: "closed", state_reason: "completed" });
  });
});

describe("the app's commit identity", () => {
  it("is the app's bot user, with GitHub's noreply address", async () => {
    const { app } = makeApp({
      "GET /app": () => [200, { slug: "eyosiyas-delivery-harness" }],
      "GET /users/eyosiyas-delivery-harness[bot]": () => [200, { id: 250001, login: "eyosiyas-delivery-harness[bot]" }],
    });
    expect(await app.identity()).toEqual({ name: "eyosiyas-delivery-harness[bot]", email: "250001+eyosiyas-delivery-harness[bot]@users.noreply.github.com" });
  });
});

describe("pushing", () => {
  it("pushes with the token in git's environment only, never in its arguments or a remote URL", async () => {
    const runs: Array<Parameters<RunGit>> = [];
    const runGit: RunGit = async (...args) => (runs.push(args), "");
    const { app } = makeApp({}, { runGit });
    await app.push("/work/larkspur", "larkspur-pantry", ["main", "refs/tags/v1.0.0"]);
    const [args, options] = runs[0]!;
    expect(args).toEqual(["push", "https://github.com/eyosiyas-factory/larkspur-pantry.git", "main", "refs/tags/v1.0.0"]);
    expect(options.cwd).toBe("/work/larkspur");
    expect(JSON.stringify(args)).not.toContain("ghs_");
    expect(options.env.GIT_CONFIG_COUNT).toBe("1");
    expect(options.env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    expect(options.env.GIT_CONFIG_VALUE_0).toBe(`AUTHORIZATION: basic ${Buffer.from("x-access-token:ghs_installation").toString("base64")}`);
    expect(options.env.GIT_TERMINAL_PROMPT).toBe("0");
  });

  it("hides the token if git's error ever repeats it", async () => {
    const runGit: RunGit = async () => {
      throw new Error("fatal: could not push with ghs_installation");
    };
    const { app } = makeApp({}, { runGit });
    const err = await app.push("/w", "r", ["main"]).catch((e: Error) => e);
    expect(String(err)).not.toContain("ghs_installation");
    expect(String(err)).toContain("***");
  });
});

describe("settings from the environment", () => {
  it("are all or nothing", async () => {
    const { gitHubAppFromEnv } = await import("../src/github/github-app.js");
    expect(gitHubAppFromEnv({})).toBeUndefined();
    expect(() => gitHubAppFromEnv({ GITHUB_APP_ID: "1" })).toThrow(/GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY_PATH, GITHUB_ORG/);
  });
});

// Found on contract-check attempt 9: one "fetch failed" on a GitHub call 34 s into the build ended the whole order.
describe("temporary GitHub failures", () => {
  const repoBody = { full_name: "eyosiyas-factory/shop", html_url: "h", clone_url: "c" };
  const noSleep = { retryDelaysMs: [1, 1, 1], sleep: async () => {} };

  /** Fails the first `n` calls that match with `fail`, then lets them through to the fake. */
  function flaky(inner: typeof fetch, match: (method: string, path: string) => boolean, n: number, fail: () => Promise<Response>): typeof fetch {
    let left = n;
    return async (input, init) => {
      const url = new URL(String(input));
      if (left > 0 && match(init?.method ?? "GET", url.pathname)) {
        left -= 1;
        return fail();
      }
      return inner(input, init);
    };
  }
  const networkError = async (): Promise<Response> => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
  };

  it("are tried again on a network error, a 5xx and a 429", async () => {
    for (const fail of [networkError, async () => new Response("{}", { status: 502 }), async () => new Response("{}", { status: 429 })]) {
      const gh = fakeGitHub({ ...tokenRoute(), "GET /repos/eyosiyas-factory/shop": () => [200, repoBody] });
      const app = new GitHubApp({ appId: "1", installationId: "194001", privateKey, org: "eyosiyas-factory", ...noSleep,
        fetch: flaky(gh.fetch, (m, p) => m === "GET" && p.endsWith("/shop"), 2, fail) });
      await expect(app.ensureRepo("shop")).resolves.toMatchObject({ fullName: "eyosiyas-factory/shop", created: false });
    }
  });

  it("give up after the last delay, and never try a 401 again", async () => {
    const gh = fakeGitHub({ ...tokenRoute(), "GET /repos/eyosiyas-factory/shop": () => [200, repoBody] });
    const app = new GitHubApp({ appId: "1", installationId: "194001", privateKey, org: "eyosiyas-factory", ...noSleep,
      fetch: flaky(gh.fetch, (m, p) => p.endsWith("/shop"), 9, networkError) });
    await expect(app.ensureRepo("shop")).rejects.toThrow(/fetch failed/);

    let calls = 0;
    const app401 = new GitHubApp({ appId: "1", installationId: "194001", privateKey, org: "eyosiyas-factory", ...noSleep,
      fetch: async () => (calls++, new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })) });
    await expect(app401.ensureRepo("shop")).rejects.toThrow(/401/);
    expect(calls).toBe(1);
  });

  it("open no second issue when the answer to the first was lost: the retry finds it by title", async () => {
    const issues: Array<{ number: number; title: string; html_url: string }> = [];
    const gh = fakeGitHub({
      ...tokenRoute(),
      "GET /repos/eyosiyas-factory/shop/issues": () => [200, issues],
      "POST /repos/eyosiyas-factory/shop/issues": (body) => {
        const issue = { number: issues.length + 1, title: (body as { title: string }).title, html_url: `u${issues.length + 1}` };
        issues.push(issue);
        return [201, issue];
      },
    });
    let lose = 1;
    const doFetch: typeof fetch = async (input, init) => {
      const answer = await gh.fetch(input, init);
      if (init?.method === "POST" && String(input).endsWith("/issues") && lose-- > 0) throw new TypeError("fetch failed");
      return answer;
    };
    const app = new GitHubApp({ appId: "1", installationId: "194001", privateKey, org: "eyosiyas-factory", ...noSleep, fetch: doFetch });
    await expect(app.ensureIssue("shop", { title: "Rule 1", body: "b" })).resolves.toMatchObject({ number: 1, created: false });
    expect(issues).toHaveLength(1);
  });

  it("try a push again when git cannot reach GitHub", async () => {
    let runs = 0;
    const runGit: RunGit = async () => {
      if (++runs === 1) throw new Error("fatal: unable to access 'https://github.com/x.git/': Could not resolve host: github.com");
      return "";
    };
    const { app } = makeApp({}, { runGit, ...noSleep });
    await app.push("/tmp/x", "shop", ["+run/a"]);
    expect(runs).toBe(2);
  });
});
