import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
  const secret = env.SIMHOURS_WEBHOOK_SECRET;
  if (!secret) throw new Error("SIMHOURS_WEBHOOK_SECRET is not set (the registration secret Sim Hours showed once)");

  return {
    secret,
    dbPath: env.HARNESS_DB ?? "workdir/harness.db",
    port: Number(env.PORT ?? 8787),
    connectWorld: connectMcpWorld,
    recordsDir: env.HARNESS_RECORDS_DIR ?? "records",
    commit: env.HARNESS_COMMIT ?? harnessCommit(),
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

/** The commit the harness runs from: recorded in the ledger and named in release records. */
function harnessCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}
