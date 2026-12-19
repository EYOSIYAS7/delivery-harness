import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../errors.js";
import type { Mold } from "../discovery/mold-schema.js";
import { MOLD_VERSION } from "../discovery/mold-schema.js";
import type { AgentRequest, AgentResult } from "../models/types.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";
import { safeName, type LedgerInput } from "../records.js";
import { planIssues, type PlannedIssue } from "./plan.js";
import { BUILDER_SYSTEM, BUILDER_TOOLS, issuePrompt, repairPrompt } from "./prompt.js";
import { changedFiles, commitMessage, createWorkspace, git, type Author } from "./workspace.js";

/** What the build stage needs of GitHub: the harness's App (issue 05) or a stand-in. */
export interface ProductRepos {
  ensureRepo(name: string, description?: string): Promise<{ fullName: string; htmlUrl: string; created: boolean }>;
  ensureIssue(repo: string, issue: { title: string; body: string }): Promise<{ number: number; url: string; created: boolean }>;
  closeIssue(repo: string, number: number, comment: string): Promise<void>;
  identity(): Promise<Author>;
  push(cwd: string, repo: string, refs: string[]): Promise<void>;
  repoUrl(name: string): string;
}

/** What the build stage needs of the model router: a coding-agent session on the `implement` route. */
export interface BuildAgents {
  agent(stage: string, request: AgentRequest): Promise<AgentResult & { stage: string }>;
}

export interface BuildOptions {
  repos: ProductRepos | undefined;
  agents: BuildAgents | undefined;
  /** Where each run's working copy lives (outside the product repository, inside the harness's `workdir/`). */
  buildsDir: string;
  /** The harness commit, recorded in the ledger. */
  harnessCommit: string;
  /** Wraps the product's own test run (no network): `bwrap` arguments for a working folder. */
  testSandbox?: (cwd: string) => string[];
  /** Runs the product's tests and its load check; replaced in tests. */
  runTests?: (dir: string) => Promise<TestRun>;
  /** The whole build must end by then (default 45 minutes, inside the run's build phase). */
  buildLimitMs?: number;
  sessionLimitMs?: number;
  maxTurns?: number;
  sessionBudgetUsd?: number;
  now?: () => number;
}

export interface TestRun {
  ok: boolean;
  output: string;
}

const DEFAULT_BUILD_LIMIT_MS = 45 * 60_000;
const DEFAULT_SESSION_LIMIT_MS = 15 * 60_000;
const MIN_SESSION_MS = 2 * 60_000;
const DEFAULT_MAX_TURNS = 30;
const DEFAULT_SESSION_BUDGET_USD = 0.75;
/** Files only the harness writes; a session that changes one has them put back. */
const PROVIDED = ["runtime", "src/main.ts", "mold", "package.json"];

/**
 * The build stage (spec stories 16–22): create the product repository through the GitHub App, commit the runtime and
 * the mold as the harness's own commits, plan the work into issues, run the builder on each issue inside the working
 * copy under caps, commit what it wrote under the App's name with the issue and run named, push, close the issue.
 * Then the product's own tests must pass (one repair session if not). Each commit is one ledger line; this stage's own
 * line carries no cost, so no figure is counted twice.
 */
export function implementStage(options: BuildOptions): Stage {
  const now = options.now ?? Date.now;
  return {
    name: "implement",
    state: "building",
    async run(ctx: StageContext): Promise<StageResult> {
      const { order, records } = ctx;
      const { repos, agents } = options;
      if (!repos) return fail("The build has no GitHub App to make the product repository with (GITHUB_APP_* is not set).");
      if (!agents) return fail("The build has no model route for the implement stage.");
      let mold: Mold;
      try {
        mold = records.readMoldJson(order.productId, MOLD_VERSION) as Mold;
        if (!Array.isArray(mold.rules)) throw new Error("no rules");
      } catch (err) {
        return fail(`The build found no mold ${MOLD_VERSION} for ${order.productId} (${errorMessage(err)}).`);
      }

      const started = now();
      const deadline = started + (options.buildLimitMs ?? DEFAULT_BUILD_LIMIT_MS);
      const repoName = order.productId.replace(/-[0-9a-f]{8}$/, "");
      const branch = `run/${safeName(order.runId)}`;
      const repo = await repos.ensureRepo(repoName, `${order.clientName}: built by the delivery harness`);
      const author = await repos.identity();
      const dir = join(options.buildsDir, safeName(order.productId));
      const ledger = (line: Omit<LedgerInput, "product_id" | "order_id" | "run_id" | "harness_commit">) =>
        records.appendLedger(order.productId, { product_id: order.productId, order_id: order.orderId, run_id: order.runId, harness_commit: options.harnessCommit, ...line });

      const t0 = new Date();
      // The world's real records from discovery go into the repository beside the mold (Larkspur attempt 5: without them
      // the builder guessed the order's field names and the app deferred most tickets).
      const samplesFile = records.worldPath(order.runId, "samples");
      const samples = existsSync(samplesFile) ? (JSON.parse(readFileSync(samplesFile, "utf8")) as unknown) : undefined;
      const space = await createWorkspace({ dir, branch, mold, author, run: order.runId, harness: `delivery-harness ${options.harnessCommit.slice(0, 7)}`, samples });
      for (const c of space.commits) {
        ledger({ stage: "implement/harness", harness: "delivery-harness", model: "none", tokens: 0, cost_usd: 0, started_at: t0.toISOString(), finished_at: new Date().toISOString(), duration_ms: 0, outcome: "passed", note: c.summary, commit: c.sha });
      }
      // The first run of a client also makes the repository's default branch, so a visitor sees the product at once.
      await repos.push(dir, repoName, repo.created ? [`+${branch}`, `${branch}:refs/heads/main`] : [`+${branch}`]);

      const planned = planIssues(mold);
      const issues: Array<PlannedIssue & { number: number; url: string }> = [];
      for (const p of planned) {
        const opened = await repos.ensureIssue(repoName, { title: p.title, body: `${p.body}\n\nRun: ${order.runId}` });
        issues.push({ ...p, number: opened.number, url: opened.url });
      }

      const sessions: Array<{ issue: number; commit: string | null; outcome: string; tokens: number; costUsd: number; model: string }> = [];
      const notes: string[] = [];
      let skipped = 0;
      for (const [i, issue] of issues.entries()) {
        if (ctx.stopping()) throw new StoppedError();
        const left = deadline - now();
        if (left < MIN_SESSION_MS) {
          skipped = issues.length - i;
          notes.push(`the build limit was reached before ${skipped} issues`);
          break;
        }
        const timeoutMs = Math.min(options.sessionLimitMs ?? DEFAULT_SESSION_LIMIT_MS, Math.max(MIN_SESSION_MS, Math.floor(left / (issues.length - i))));
        const session = await runSession({
          ctx, options, dir, author, repoName, branch, issue, label: `implement/#${issue.number}`, timeoutMs,
          prompt: issuePrompt({ mold, issue, number: i + 1, total: issues.length, runId: order.runId }),
          summary: `Implement: ${issue.title}`,
          ledger,
        });
        sessions.push(session);
        if (session.note) notes.push(session.note);
        if (session.agentError) return fail(`Issue #${issue.number}: ${session.agentError}`, sessions);
      }

      // The product's own tests must pass before the gate (spec story 21): one repair session if they do not.
      let tests = await (options.runTests ?? ((d) => runProductTests(d, options.testSandbox)))(dir);
      if (!tests.ok && deadline - now() >= MIN_SESSION_MS) {
        const fix = await repos.ensureIssue(repoName, { title: "Make the product's tests and load check pass", body: `The tests failed after the rules were built:\n\n\`\`\`\n${tests.output.slice(-1500)}\n\`\`\`\n\nRun: ${order.runId}` });
        const session = await runSession({
          ctx, options, dir, author, repoName, branch, issue: { title: "Make the product's tests and load check pass", body: "", rules: [], number: fix.number }, label: `implement/#${fix.number}`,
          timeoutMs: Math.min(options.sessionLimitMs ?? DEFAULT_SESSION_LIMIT_MS, Math.max(MIN_SESSION_MS, deadline - now())),
          prompt: repairPrompt(tests.output), summary: "Fix: make the product's tests pass", ledger,
        });
        sessions.push(session);
        if (session.agentError) return fail(`Repair: ${session.agentError}`, sessions);
        tests = await (options.runTests ?? ((d) => runProductTests(d, options.testSandbox)))(dir);
      }
      const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
      // A client's first run also moves the default branch to what was built; later runs are on their own branches.
      if (repo.created && tests.ok) await repos.push(dir, repoName, [`+HEAD:refs/heads/main`]);
      const buildFile = records.writeBuild(order.productId, order.runId, {
        repo: repo.fullName,
        repo_url: repos.repoUrl(repoName),
        branch,
        commit: head,
        issues: issues.map((x) => ({ number: x.number, title: x.title, rules: x.rules, url: x.url })),
        sessions,
        builder_tools: BUILDER_TOOLS,
        builder_system: BUILDER_SYSTEM,
        tests_passed: tests.ok,
        notes,
      });
      const totals = `${sessions.length} sessions, ${sessions.reduce((n, s) => n + s.tokens, 0)} tokens, $${sessions.reduce((n, s) => n + s.costUsd, 0).toFixed(4)} (on the per-commit ledger lines)`;
      if (!tests.ok) {
        return { outcome: "failed", note: `The product's tests failed after the repair: ${tests.output.slice(-400).replace(/\s+/g, " ")} (${totals}; see ${buildFile}).` };
      }
      return {
        outcome: "passed",
        note: `Built ${repo.fullName} on branch ${branch} at ${head.slice(0, 7)}: ${issues.length} issues, ${totals}.${notes.length ? ` ${notes.join("; ")}.` : ""}`,
      };
    },
  };
}

export interface SessionRecord {
  issue: number;
  commit: string | null;
  outcome: string;
  tokens: number;
  costUsd: number;
  model: string;
  note?: string;
  agentError?: string;
}

export async function runSession(a: {
  ctx: StageContext;
  options: Pick<BuildOptions, "repos" | "agents" | "maxTurns" | "sessionBudgetUsd">;
  /** The model route: the build's `implement` (default) or a change order's `change_edit`. */
  route?: "implement" | "change_edit";
  dir: string;
  author: Author;
  repoName: string;
  branch: string;
  issue: PlannedIssue & { number: number };
  label: string;
  timeoutMs: number;
  prompt: string;
  summary: string;
  ledger: (line: Omit<LedgerInput, "product_id" | "order_id" | "run_id" | "harness_commit">) => void;
}): Promise<SessionRecord> {
  const { ctx, options, dir, author, repoName, issue } = a;
  const startedAt = new Date();
  let result: AgentResult;
  try {
    result = await options.agents!.agent(a.route ?? "implement", {
      prompt: a.prompt,
      cwd: dir,
      maxTurns: options.maxTurns ?? DEFAULT_MAX_TURNS,
      maxBudgetUsd: options.sessionBudgetUsd ?? DEFAULT_SESSION_BUDGET_USD,
      timeoutMs: a.timeoutMs,
      allowedTools: BUILDER_TOOLS,
      appendSystemPrompt: BUILDER_SYSTEM,
    });
  } catch (err) {
    a.ledger({ stage: a.label, harness: "none", model: "none", tokens: 0, cost_usd: 0, started_at: startedAt.toISOString(), finished_at: new Date().toISOString(), duration_ms: Date.now() - startedAt.getTime(), outcome: "failed", note: errorMessage(err), issue: issue.number });
    return { issue: issue.number, commit: null, outcome: "failed", tokens: 0, costUsd: 0, model: "none", agentError: errorMessage(err) };
  }

  // The builder may not change what the harness provided: put those files back.
  const touched = (await changedFiles(dir)).filter((f) => PROVIDED.some((p) => f === p || f.startsWith(`${p}/`)));
  if (touched.length > 0) {
    await git(dir, ["checkout", "HEAD", "--", ...PROVIDED.filter((p) => existsSync(join(dir, p)))]);
    await git(dir, ["clean", "-fdq", "--", "runtime", "mold"]);
  }
  const changed = await changedFiles(dir);
  let commit: string | null = null;
  if (changed.length > 0) {
    const identity = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
    await git(dir, ["add", "-A"], identity);
    await git(dir, ["commit", "-q", "-m", commitMessage(a.summary, { issue: issue.number, run: ctx.order.runId, stage: "implement", harness: result.harness, model: result.model })], identity);
    commit = (await git(dir, ["rev-parse", "HEAD"])).trim();
  }
  const notes: string[] = [];
  if (touched.length > 0) notes.push(`issue #${issue.number}: the builder changed provided files (${touched.slice(0, 3).join(", ")}); they were put back`);
  if (!result.finished) notes.push(`issue #${issue.number}: the session stopped on ${result.stopReason}`);
  if (commit === null) notes.push(`issue #${issue.number}: the session changed nothing`);
  const outcome = result.finished && commit !== null ? "passed" : "failed";
  a.ledger({
    stage: a.label, harness: result.harness, model: result.model, route: result.route, tokens: result.tokensIn + result.tokensOut, tokens_in: result.tokensIn, tokens_out: result.tokensOut, cost_usd: result.costUsd, cost_kind: result.costKind,
    started_at: startedAt.toISOString(), finished_at: new Date().toISOString(), duration_ms: result.durationMs, outcome,
    note: `${a.summary}${notes.length ? `: ${notes.join("; ")}` : ""}`, issue: issue.number, ...(commit ? { commit: commit } : {}),
  });
  if (commit) {
    await options.repos!.push(dir, repoName, [`+HEAD:refs/heads/${a.branch}`]);
    if (outcome === "passed") await options.repos!.closeIssue(repoName, issue.number, `Done in ${commit.slice(0, 7)} (run ${ctx.order.runId}).`);
  }
  return { issue: issue.number, commit, outcome, tokens: result.tokensIn + result.tokensOut, costUsd: result.costUsd, model: result.model, ...(notes.length ? { note: notes.join("; ") } : {}) };
}

/** The product's load check and its own tests, in the sandbox with no network and only the basic environment. */
export async function runProductTests(dir: string, sandbox?: (cwd: string) => string[]): Promise<TestRun> {
  const testDir = join(dir, "test");
  const files = existsSync(testDir) ? readdirSync(testDir).filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`) : [];
  if (files.length === 0) return { ok: false, output: "The builder wrote no tests (test/*.test.ts)." };
  const load = await run(dir, ["node", "--disable-warning=ExperimentalWarning", "-e", "import('./src/product.ts').then((m) => { if (!m.product || typeof m.product.handle !== 'function') { console.error('src/product.ts must export `product` with a handle function'); process.exit(3); } })"], sandbox);
  if (load.code !== 0) return { ok: false, output: `Loading src/product.ts failed:\n${load.output}` };
  const tests = await run(dir, ["node", "--disable-warning=ExperimentalWarning", "--test", ...files], sandbox);
  return { ok: tests.code === 0, output: tests.output };
}

function run(cwd: string, command: string[], sandbox?: (cwd: string) => string[]): Promise<{ code: number | null; output: string }> {
  const argv = sandbox ? ["bwrap", ...sandbox(cwd), "--", ...command] : command;
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"]) if (process.env[key] !== undefined) env[key] = process.env[key]!;
  return new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (c: Buffer) => (output = (output + c.toString()).slice(-20_000)));
    child.stderr.on("data", (c: Buffer) => (output = (output + c.toString()).slice(-20_000)));
    child.on("error", (err) => (clearTimeout(timer), resolve({ code: -1, output: errorMessage(err) })));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, output })));
  });
}

function fail(note: string, sessions: SessionRecord[] = []): StageResult {
  return { outcome: "failed", note: sessions.length ? `${note} (${sessions.length} sessions had run)` : note };
}
