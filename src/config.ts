import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FrontDoorOptions } from "./front-door.js";
import { RECORD_FOLDERS } from "./records.js";
import { keywordReader, modelReader, readerChain } from "./reading/ticket-reader.js";
import { modelPolicyReader, patternPolicyReader, policyReaderChain } from "./reading/policy-reader.js";
import { connectMcpWorld, retryConnect } from "./world/world-client.js";
import { modelRouterFromEnv } from "./models/config.js";
import { gitHubAppFromEnv } from "./github/github-app.js";
import { bwrapArgs, bwrapAvailable, secretFolders } from "./models/sandbox.js";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

/** Sim Hours' relay MCP server (Factory contract v1, Relay transport). */
const DEFAULT_RELAY_URL = "https://simhours.10academy.org/api/mcp/relay";

/** Coding harnesses and models the harness registers in `describe`. */
const HARNESSES = ["claude-code"];
const MODELS = ["claude-haiku-5-5"];

/**
 * Front door settings from the environment. The registration secret is read here and only
 * handed to the front door's signature verifier; nothing else holds or prints it.
 */
export function frontDoorOptionsFromEnv(env: Record<string, string | undefined>): FrontDoorOptions {
  // Sim Hours' endpoint card names it SIMHOURS_SIGNING_SECRET; the older name still works.
  const relayKey = env.SIMHOURS_RELAY_KEY ?? "";
  let secret = env.SIMHOURS_SIGNING_SECRET || env.SIMHOURS_WEBHOOK_SECRET;
  if (!secret && relayKey) {
    // Relay only: nothing reaches the local HTTPS front door, so lock it with a secret no one holds.
    secret = `whsec_${randomBytes(32).toString("base64")}`;
  }
  if (!secret) {
    throw new Error("Neither SIMHOURS_SIGNING_SECRET nor SIMHOURS_RELAY_KEY is set (the secret or relay key Sim Hours showed once)");
  }

  // The records sit at the repository root, where Final 3 names them (ledger/, conversations/, deliveries/).
  const recordsDir = env.HARNESS_RECORDS_DIR ?? ".";
  const commit = env.HARNESS_COMMIT ?? harnessCommit();
  return {
    secret,
    dbPath: env.HARNESS_DB ?? "workdir/harness.db",
    port: Number(env.PORT ?? 8787),
    connectWorld: retryConnect(connectMcpWorld),
    recordsDir,
    commit,
    checkSource: () => sourceMismatch(commit, recordsDir),
    publicUrl: env.HARNESS_PUBLIC_URL ?? "",
    // Nemotron reads tickets when a key is set; the keyword reader takes over whenever it cannot.
    ticketReader: env.NVIDIA_API_KEY
      ? readerChain([modelReader({ apiKey: env.NVIDIA_API_KEY, ...(env.TICKET_READER_MODEL ? { model: env.TICKET_READER_MODEL } : {}) }), keywordReader], (line) => console.log(line))
      : keywordReader,
    // Change orders: the pattern reader first (deterministic on dates and money), a model only for wording it misses.
    policyReader: env.NVIDIA_API_KEY ? policyReaderChain([patternPolicyReader, modelPolicyReader({ apiKey: env.NVIDIA_API_KEY })]) : patternPolicyReader,
    smokeQuery: env.HARNESS_SMOKE_QUERY ?? "",
    models: modelRouterFromEnv(env, { log: (line) => console.log(line) }).router,
    // The build stage makes each product's repository as the harness's GitHub App (issue 05).
    ...(gitHubAppFromEnv(env) ? { repos: gitHubAppFromEnv(env)! } : {}),
    // The product's own tests run with no network, in the same sandbox the builder works in.
    ...(env.HARNESS_SANDBOX !== "off" && bwrapAvailable()
      ? { buildSandbox: (cwd: string) => bwrapArgs(cwd, { hide: [resolve(fileURLToPath(new URL("..", import.meta.url))), ...secretFolders()], network: false }) }
      : {}),
    ...(env.HARNESS_SANDBOX !== "off" && bwrapAvailable()
      ? { checkSandbox: (cwd: string) => bwrapArgs(cwd, { hide: [resolve(fileURLToPath(new URL("..", import.meta.url))), ...secretFolders()], network: true }) }
      : {}),
    ...(env.HARNESS_SANDBOX !== "off" && bwrapAvailable()
      ? { deploySandbox: (dir: string, store: string) => bwrapArgs(dir, { hide: [resolve(fileURLToPath(new URL("..", import.meta.url))), ...secretFolders()], network: true, writable: [dirname(store)] }) }
      : {}),
    ...(env.HARNESS_BUILD_LIMIT_MIN ? { buildLimitMs: Number(env.HARNESS_BUILD_LIMIT_MIN) * 60_000 } : {}),
    // Advisory by the developer's decision (Dec 19): a graded run with no deployed app scores nothing. HARNESS_GATE=blocking restores the blocking gate.
    gateAdvisory: env.HARNESS_GATE !== "blocking",
    ...(relayKey
      ? { relay: { url: env.SIMHOURS_RELAY_URL || DEFAULT_RELAY_URL, key: relayKey, connect: connectMcpWorld } }
      : {}),
    // The built desk beside this module: dist/reference-desk/main.js.
    deskCommand: [process.execPath, "--disable-warning=ExperimentalWarning", fileURLToPath(new URL("./reference-desk/main.js", import.meta.url))],
    identity: {
      // The name registered in Sim Hours must be unique there, so it can be set per registration.
      name: env.HARNESS_NAME ?? packageJson.name,
      version: packageJson.version,
      repo_url: env.HARNESS_REPO_URL ?? "",
      harnesses: HARNESSES,
      models: MODELS,
    },
  };
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The commit the harness runs from: recorded in the ledger and named in release records. */
function harnessCommit(): string {
  try {
    return git("rev-parse", "HEAD").trim();
  } catch {
    return "unknown";
  }
}

/**
 * Why the harness tree does not hold exactly the code of `commit`: HEAD moved since the harness
 * started, there are uncommitted changes, or the commit is not pushed (so `repo_url` lacks it). The records folder is left out: the run writes it,
 * and it is committed after the run.
 */
function sourceMismatch(commit: string, recordsDir: string): string | null {
  try {
    const head = git("rev-parse", "HEAD").trim();
    if (head !== commit) return `the harness tree is at ${head}, not at ${commit} that the running harness started from`;
    const records = relative(repoRoot, resolve(recordsDir));
    // Records at the root: each of their folders is left out (the run writes them and they are committed after it).
    const folders = records === "" ? [...RECORD_FOLDERS] : records && !records.startsWith("..") && !isAbsolute(records) ? [records] : [];
    const exclude = folders.map((f) => `:(exclude)${f}`);
    const changes = git("status", "--porcelain", "--", ".", ...exclude).trim();
    if (changes) return `the harness tree has uncommitted changes (${changes.split("\n").length} paths)`;
    try {
      // Fails when HEAD is not on the upstream branch as last fetched or pushed, or there is no upstream.
      git("merge-base", "--is-ancestor", "HEAD", "@{upstream}");
    } catch {
      return `commit ${commit} is not pushed to the harness repository's remote branch`;
    }
    return null;
  } catch (err) {
    return `the harness tree could not be checked with git (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`;
  }
}
