import { execFile } from "node:child_process";
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * The harness's own GitHub identity (issue 05): a GitHub App installed on an organization. It signs
 * in with a short-lived JWT, swaps it for an installation token (one hour), and with that creates the
 * product repositories, opens and closes their issues, and pushes. GitHub shows all of it as made by
 * `<app>[bot]`, not by a person. The token never reaches git's arguments, a remote URL on disk, or a log.
 */

/** A JWT for the GitHub App: RS256, issued by the app id, back-dated 60 s for clock drift, valid 9 more minutes. */
export function appJwt(appId: string, privateKeyPem: string, now: Date): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: appId, iat: seconds - 60, exp: seconds + 540 })}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(privateKeyPem).toString("base64url")}`;
}

export type RunGit = (args: string[], options: { cwd: string; env: Record<string, string> }) => Promise<string>;

export interface GitHubAppOptions {
  appId: string;
  installationId: string;
  privateKey: string;
  org: string;
  apiUrl?: string;
  gitBaseUrl?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  runGit?: RunGit;
  /** Waits before each retry of a temporary failure (default 1, 3, 9 s). */
  retryDelaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

export interface Repo {
  fullName: string;
  htmlUrl: string;
  cloneUrl: string;
  created: boolean;
}

export class GitHubError extends Error {
  override name = "GitHubError";
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A token is renewed when it has less than this left. */
const RENEW_BEFORE_MS = 5 * 60_000;

/**
 * A failure worth trying again: a network error, a timeout, a 5xx or a 429; never another 4xx. Found on contract-check
 * attempt 9: one "fetch failed" on a GitHub call 34 s into the build ended the whole order.
 */
function temporary(err: unknown): boolean {
  if (err instanceof GitHubError) return err.status >= 500 || err.status === 429;
  const code = (err as { code?: unknown; cause?: { code?: unknown } } | null)?.code ?? (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  const text = `${err instanceof Error ? err.message : String(err)} ${typeof code === "string" ? code : ""}`;
  return /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|socket hang up|timed? ?out|aborted due to timeout|Could not resolve host|unable to access|Connection (reset|refused|timed out)|\b(50[0234])\b/i.test(text);
}

export class GitHubApp {
  readonly org: string;
  readonly #options: GitHubAppOptions;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  #token: { value: string; expiresAt: number } | undefined;
  #identity: { name: string; email: string } | undefined;

  constructor(options: GitHubAppOptions) {
    this.org = options.org;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? (() => new Date());
  }

  /** The repository's web address, whether or not it exists yet. */
  repoUrl(name: string): string {
    return `${this.#gitBase()}/${this.org}/${name}`;
  }

  /** Repeats `fn` on a temporary failure; each caller's `fn` is safe to repeat. */
  async #retrying<T>(fn: () => Promise<T>): Promise<T> {
    const delays = this.#options.retryDelaysMs ?? [1_000, 3_000, 9_000];
    const sleep = this.#options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        if (attempt >= delays.length || !temporary(err)) throw err;
        await sleep(delays[attempt]!);
      }
    }
  }

  /** A creating POST is not repeated on its own (its answer may be lost after GitHub acted): the whole look-up-then-create is. */
  async ensureRepo(name: string, description = ""): Promise<Repo> {
    return this.#retrying(() => this.#ensureRepo(name, description));
  }

  async #ensureRepo(name: string, description: string): Promise<Repo> {
    const existing = await this.#api("GET", `/repos/${this.org}/${name}`, undefined, { allow404: true, once: true });
    if (existing) return toRepo(existing, false);
    const created = await this.#api("POST", `/orgs/${this.org}/repos`, {
      name,
      description,
      private: false,
      has_issues: true,
      has_wiki: false,
      auto_init: false,
    }, { once: true });
    return toRepo(created, true);
  }

  async deleteRepo(name: string): Promise<void> {
    await this.#api("DELETE", `/repos/${this.org}/${name}`);
  }

  /** Opens an issue, or answers the one that already has this title, so a retried stage opens no second one. */
  async ensureIssue(repo: string, issue: { title: string; body: string; labels?: string[] }): Promise<{ number: number; url: string; created: boolean }> {
    return this.#retrying(() => this.#ensureIssue(repo, issue));
  }

  async #ensureIssue(repo: string, issue: { title: string; body: string; labels?: string[] }): Promise<{ number: number; url: string; created: boolean }> {
    const list = (await this.#api("GET", `/repos/${this.org}/${repo}/issues?state=all&per_page=100`, undefined, { once: true })) as Array<{ number: number; title: string; html_url: string; pull_request?: unknown }>;
    const found = list.find((i) => !i.pull_request && i.title === issue.title);
    if (found) return { number: found.number, url: found.html_url, created: false };
    const created = (await this.#api("POST", `/repos/${this.org}/${repo}/issues`, {
      title: issue.title,
      body: issue.body,
      ...(issue.labels ? { labels: issue.labels } : {}),
    }, { once: true })) as { number: number; html_url: string };
    return { number: created.number, url: created.html_url, created: true };
  }

  async closeIssue(repo: string, number: number, comment: string): Promise<void> {
    await this.#api("POST", `/repos/${this.org}/${repo}/issues/${number}/comments`, { body: comment });
    await this.#api("PATCH", `/repos/${this.org}/${repo}/issues/${number}`, { state: "closed", state_reason: "completed" });
  }

  /** The app's bot user, as git author and committer: GitHub links such commits to the app. */
  async identity(): Promise<{ name: string; email: string }> {
    if (this.#identity) return this.#identity;
    const app = (await this.#api("GET", "/app", undefined, { useJwt: true })) as { slug: string };
    const login = `${app.slug}[bot]`;
    const user = (await this.#api("GET", `/users/${encodeURIComponent(login)}`)) as { id: number };
    this.#identity = { name: login, email: `${user.id}+${login}@users.noreply.github.com` };
    return this.#identity;
  }

  /** Push refs from a local repository, the token passed to git as an HTTP header through its environment. */
  async push(cwd: string, repo: string, refs: string[]): Promise<void> {
    const token = await this.#installationToken();
    const env: Record<string, string> = {
      ...pick(process.env, ["PATH", "HOME", "LANG"]),
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `${this.#gitBase()}/.extraheader`.replace(/^/, "http."),
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    };
    try {
      // Pushing the same refs again is safe.
      await this.#retrying(() => (this.#options.runGit ?? runGit)(["push", `${this.repoUrl(repo)}.git`, ...refs], { cwd, env }));
    } catch (err) {
      throw new Error(hide(String(err instanceof Error ? err.message : err), token));
    }
  }

  #gitBase(): string {
    return (this.#options.gitBaseUrl ?? "https://github.com").replace(/\/+$/, "");
  }

  async #installationToken(): Promise<string> {
    const now = this.#now().getTime();
    if (this.#token && this.#token.expiresAt - now > RENEW_BEFORE_MS) return this.#token.value;
    const answer = (await this.#api("POST", `/app/installations/${this.#options.installationId}/access_tokens`, undefined, { useJwt: true })) as {
      token: string;
      expires_at: string;
    };
    this.#token = { value: answer.token, expiresAt: Date.parse(answer.expires_at) };
    return answer.token;
  }

  async #api(method: string, path: string, body?: unknown, options: { useJwt?: boolean; allow404?: boolean; once?: boolean } = {}): Promise<any> {
    return options.once ? this.#apiOnce(method, path, body, options) : this.#retrying(() => this.#apiOnce(method, path, body, options));
  }

  async #apiOnce(method: string, path: string, body: unknown, options: { useJwt?: boolean; allow404?: boolean }): Promise<any> {
    const bearer = options.useJwt ? appJwt(this.#options.appId, this.#options.privateKey, this.#now()) : await this.#installationToken();
    const response = await this.#fetch(`${(this.#options.apiUrl ?? "https://api.github.com").replace(/\/+$/, "")}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "delivery-harness",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404 && options.allow404) return undefined;
    if (response.status === 204) return undefined;
    const text = await response.text();
    if (!response.ok) {
      let message = text.slice(0, 300);
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? message;
      } catch {
        // not JSON
      }
      throw new GitHubError(`GitHub ${method} ${path.split("?")[0]} answered ${response.status}: ${hide(message, bearer)}`, response.status);
    }
    return text ? JSON.parse(text) : undefined;
  }
}

function toRepo(value: { full_name: string; html_url: string; clone_url: string }, created: boolean): Repo {
  return { fullName: value.full_name, htmlUrl: value.html_url, cloneUrl: value.clone_url, created };
}

function hide(text: string, secret: string): string {
  return secret ? text.split(secret).join("***") : text;
}

function pick(source: Record<string, string | undefined>, keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

const runGit: RunGit = (args, options) =>
  new Promise((resolve, reject) => {
    execFile("git", args, { cwd: options.cwd, env: options.env, timeout: 120_000 }, (err, stdout, stderr) =>
      err ? reject(new Error(`git ${args[0]} failed: ${stderr.trim() || err.message}`)) : resolve(stdout),
    );
  });

const SETTINGS = ["GITHUB_APP_ID", "GITHUB_APP_INSTALLATION_ID", "GITHUB_APP_PRIVATE_KEY_PATH", "GITHUB_ORG"] as const;

/** The GitHub App from `.env`, or undefined when none of its settings is present. Half-set settings are an error. */
export function gitHubAppFromEnv(env: Record<string, string | undefined>): GitHubApp | undefined {
  const missing = SETTINGS.filter((key) => !env[key]);
  if (missing.length === SETTINGS.length) return undefined;
  if (missing.length) throw new Error(`the GitHub App needs ${missing.join(", ")} as well`);
  return new GitHubApp({
    appId: env.GITHUB_APP_ID!,
    installationId: env.GITHUB_APP_INSTALLATION_ID!,
    privateKey: readFileSync(env.GITHUB_APP_PRIVATE_KEY_PATH!, "utf8"),
    org: env.GITHUB_ORG!,
  });
}
