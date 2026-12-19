import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Mold } from "../discovery/mold-schema.js";
import { renderMold } from "../discovery/mold-schema.js";

/** The runtime folder in this harness, copied into each product repository. */
export const RUNTIME_DIR = fileURLToPath(new URL("../../runtime/", import.meta.url));

export interface Author {
  name: string;
  email: string;
}

export function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", GIT_TERMINAL_PROMPT: "0", ...env }, timeout: 120_000, maxBuffer: 10_000_000 }, (err, stdout, stderr) =>
      err ? reject(new Error(`git ${args[0]} failed: ${stderr.trim() || err.message}`)) : resolve(stdout),
    );
  });
}

/** A commit message in the shape the harness uses everywhere: what it did, then which issue, run, stage and harness. */
export function commitMessage(summary: string, trailers: { issue?: number; run: string; stage: string; harness: string; model?: string }): string {
  return [
    summary,
    "",
    ...(trailers.issue !== undefined ? [`Refs #${trailers.issue}`] : []),
    `Run: ${trailers.run}`,
    `Stage: ${trailers.stage}`,
    `Harness: ${trailers.harness}${trailers.model ? `, model ${trailers.model}` : ""}`,
  ].join("\n");
}

/** What the harness itself puts in a product repository (everything else the builder writes). */
const PACKAGE_JSON = `${JSON.stringify({ name: "product", private: true, type: "module", engines: { node: ">=24" }, scripts: { test: "node --test test/*.test.ts" } }, null, 2)}\n`;

const MAIN_TS = `// HARNESS-PROVIDED app shape: the runtime serves the product. Write the product in src/product.ts.
import { serve } from "../runtime/index.ts";
import { product } from "./product.ts";

serve(product, { name: "product" });
`;

const PRODUCT_STUB = `// The product's rules go here (see mold/mold.md and runtime/README.md). Until they are written,
// every delivery goes to a person.
import type { Product } from "../runtime/index.ts";

export const product: Product = {
  async handle() {
    return { status: "deferred", summary: "Not built yet: handed to a person." };
  },
  async approvalDecided() {
    return { status: "deferred", summary: "Not built yet: handed to a person." };
  },
  async event() {
    return { status: "handled", summary: "Not built yet: nothing done." };
  },
};
`;

const GITIGNORE = "node_modules/\n*.db\n*.log\n";

export interface Workspace {
  dir: string;
  branch: string;
}

/**
 * A fresh working copy for a run: a git repository on the run's branch, with the app runtime committed on its own
 * (labelled as harness-provided), then the mold and the app shape. The two commits are the harness's, not the builder's.
 */
export async function createWorkspace(options: {
  dir: string;
  branch: string;
  mold: Mold;
  author: Author;
  run: string;
  harness: string;
  runtimeDir?: string;
  /** Real records the world answered during discovery (`world/<run>/samples.json`), so the builder reads field names instead of guessing them. */
  samples?: unknown;
}): Promise<Workspace & { commits: Array<{ sha: string; summary: string }> }> {
  const { dir, branch, mold, author } = options;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", branch]);
  const identity = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
  const commit = async (summary: string, body: string) => {
    await git(dir, ["add", "-A"], identity);
    await git(dir, ["commit", "-q", "-m", commitMessage(`${summary}\n\n${body}`, { run: options.run, stage: "implement", harness: options.harness })], identity);
    return { sha: (await git(dir, ["rev-parse", "HEAD"])).trim(), summary };
  };

  cpSync(options.runtimeDir ?? RUNTIME_DIR, join(dir, "runtime"), { recursive: true });
  const first = await commit("harness: app runtime", "The runtime the product stands on, copied from the delivery harness. Not written by the builder; do not edit.");

  mkdirSync(join(dir, "mold"), { recursive: true });
  writeFileSync(join(dir, "mold", "mold.json"), `${JSON.stringify(mold, null, 2)}\n`);
  writeFileSync(join(dir, "mold", "mold.md"), renderMold(mold));
  if (options.samples !== undefined) writeFileSync(join(dir, "mold", "world-samples.json"), `${JSON.stringify(options.samples, null, 2)}\n`);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.ts"), MAIN_TS);
  writeFileSync(join(dir, "src", "product.ts"), PRODUCT_STUB);
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"), PACKAGE_JSON);
  writeFileSync(join(dir, ".gitignore"), GITIGNORE);
  const second = await commit(`harness: mold ${mold.version} and the app shape`, "The mold from discovery, the entry point (src/main.ts) and a stub product the builder replaces.");
  return { dir, branch, commits: [first, second] };
}

/** The files the builder changed since the last commit (git's own list). */
export async function changedFiles(dir: string): Promise<string[]> {
  const out = await git(dir, ["status", "--porcelain", "--untracked-files=all"]);
  return out.split("\n").filter(Boolean).map((l) => l.slice(3));
}

/** Does the builder's session leave the harness-provided files as they were? Returns the ones it touched. */
export async function touchedProvided(dir: string, files: string[]): Promise<string[]> {
  return files.filter((f) => f.startsWith("runtime/") || f === "src/main.ts" || f.startsWith("mold/") || f === "package.json");
}

export function listFiles(dir: string, sub = ""): string[] {
  const base = join(dir, sub);
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === ".git" ? [] : listFiles(dir, join(sub, e.name))) : [join(sub, e.name)]));
}

export { dirname };
