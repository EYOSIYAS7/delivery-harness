import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FrontDoorOptions } from "./front-door.js";
import { connectMcpWorld } from "./world/world-client.js";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

/** Coding harnesses and models the harness registers in `describe`. */
const HARNESSES = ["claude-code"];
const MODELS = ["claude-haiku-5-5"];

/**
 * Front door settings from the environment. The registration secret is read here and only
 * handed to the front door's signature verifier; nothing else holds or prints it.
 */
export function frontDoorOptionsFromEnv(env: Record<string, string | undefined>): FrontDoorOptions {
  // Sim Hours' endpoint card names it SIMHOURS_SIGNING_SECRET; the older name still works.
  const secret = env.SIMHOURS_SIGNING_SECRET || env.SIMHOURS_WEBHOOK_SECRET;
  if (!secret) throw new Error("SIMHOURS_SIGNING_SECRET is not set (the registration secret Sim Hours showed once)");

  const recordsDir = env.HARNESS_RECORDS_DIR ?? "records";
  const commit = env.HARNESS_COMMIT ?? harnessCommit();
  return {
    secret,
    dbPath: env.HARNESS_DB ?? "workdir/harness.db",
    port: Number(env.PORT ?? 8787),
    connectWorld: connectMcpWorld,
    recordsDir,
    commit,
    checkSource: () => sourceMismatch(commit, recordsDir),
    publicUrl: env.HARNESS_PUBLIC_URL ?? "",
    smokeQuery: env.HARNESS_SMOKE_QUERY ?? "",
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
    const exclude = records && !records.startsWith("..") && !isAbsolute(records) ? [`:(exclude)${records}`] : [];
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
