import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runSession, type BuildAgents, type ProductRepos } from "../build/implement-stage.js";
import { copyApp } from "./run-case.js";
import { runProductTests } from "../build/implement-stage.js";
import { errorMessage } from "../errors.js";
import { type Mold } from "../discovery/mold-schema.js";
import { Usage } from "../discovery/model-calls.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";
import { buildKey, safeName } from "../records.js";
import type { WorldTool } from "../world/world-client.js";
import type { CheckCase } from "./check-case.js";
import { CheckServices } from "./check-services.js";
import { gaps, withVariants, writeCases, type ExaminerModels } from "./examiner.js";
import { plantedBugs } from "./planted-bugs.js";
import { runCase, type CaseRun } from "./run-case.js";

export interface CheckOptions {
  models: (ExaminerModels & BuildAgents) | undefined;
  repos: ProductRepos | undefined;
  /** Where the checks live: outside the product repository and outside the builder's sandbox. */
  checksDir: string;
  /** Scratch copies of the app for gate runs. */
  gateDir: string;
  /** Where the build stage left each run's working copy (the builder's repairs happen there). */
  buildsDir: string;
  harnessCommit: string;
  /** `bwrap` arguments (network kept) wrapping the app under test. */
  appSandbox?: (cwd: string) => string[];
  /**
   * The reference desk's command (Halden Trail only, ADR 0001): its answers are an oracle. The examiner's cases are run
   * against it too, and every disagreement with a case is recorded in the report. It never decides the gate; run 11 reads it.
   */
  oracle?: { command: readonly string[]; cwd: string; /** Which clients have a reference desk (default Halden Trail). */ client?: RegExp };
  /** Plant bugs in copies of the app and record which the checks caught (default true). */
  plantedBugs?: boolean;
  repairRounds?: number;
  /**
   * Advisory gate (developer's decision, Dec 19): when the checks cannot all pass, the best version after the repair
   * rounds is still released, and every failing check, gap or examiner failure is recorded in the note, the report and
   * the build record (`checks.advisory`). Blocking (false) fails the order instead.
   */
  advisory?: boolean;
  concurrency?: number;
  stepTimeoutMs?: number;
}

export interface BugResult {
  id: string;
  describe: string;
  caught: boolean;
  caughtBy: string[];
  /** What the first failing check said (or why the bug proves nothing). */
  evidence?: string;
  /** The bug left the app unable to load, or did not apply; it proves nothing either way. */
  skipped?: string;
}

const MAX_REPAIR_ROUNDS = 2;

/**
 * The gate for a built product (spec stories 31–38). The examiner writes check cases from the mold; the checks are kept
 * outside the product repository; the harness runs the built app as a black box against each case's fake world (and
 * against variants it derives: sent again, a service failing once); failures go back to the builder as check names and
 * rules only, for at most two repair rounds; then bugs planted in copies of the app show whether the checks catch them.
 */
export function checkStage(options: CheckOptions): Stage {
  return {
    name: "check",
    state: "testing",
    async run(ctx: StageContext): Promise<StageResult> {
      const { order, records } = ctx;
      const { models, repos } = options;
      if (!models || !repos) return fail("The gate has no model route for the examiner or no GitHub App for repairs.");
      let mold: Mold;
      let build: { branch: string; repo_url: string };
      let tools: WorldTool[];
      let samples: unknown = [];
      try {
        // The newest mold: a change order's v2 for a change, discovery's v1 for a new product.
        mold = records.readMoldJson(order.productId, records.moldVersions(order.productId).at(-1)!) as Mold;
        build = JSON.parse(readFileSync(records.buildPath(order.productId, buildKey(order)), "utf8")) as typeof build;
        // The world's tool lists and samples were kept under the run that discovered the product.
        const runs = [...new Set([order.runId, mold.run_id])];
        const toolsFile = runs.flatMap((r) => [records.worldPath(r, "tools-app"), records.worldPath(r, "tools-factory")]).find((f) => existsSync(f));
        tools = JSON.parse(readFileSync(toolsFile!, "utf8")) as WorldTool[];
        const samplesFile = runs.map((r) => records.worldPath(r, "samples")).find((f) => existsSync(f));
        if (samplesFile) samples = JSON.parse(readFileSync(samplesFile, "utf8")) as unknown;
      } catch (err) {
        return fail(`The gate found no build to check (${errorMessage(err)}).`);
      }
      const appDir = join(options.buildsDir, safeName(order.productId));
      const usage = new Usage();
      const checksPath = join(options.checksDir, safeName(order.productId), mold.version);
      mkdirSync(checksPath, { recursive: true });

      // 1. The examiner writes the cases; every rule and every contract check must be covered or excused.
      let out;
      try {
        out = await writeCases({ models, input: { mold, tools, samples }, usage });
      } catch (err) {
        if (options.advisory) return release(ctx, options, appDir, { cases: 0, failing: [], reason: `the examiner wrote no usable checks (${errorMessage(err)})` }, usage);
        return fail(`The examiner wrote no usable checks (${errorMessage(err)}).`, usage);
      }
      const missing = gaps(mold, out);
      const cases = withVariants(out.cases);
      writeFileSync(join(checksPath, "cases.json"), `${JSON.stringify({ cases: out.cases, untestable: out.untestable, not_applicable: out.notApplicable }, null, 2)}\n`);
      writeFileSync(join(checksPath, "coverage.md"), coverage(mold, out, cases));
      if (out.cases.length === 0 && options.advisory) return release(ctx, options, appDir, { cases: 0, failing: [], reason: `the examiner wrote no checks that the case format accepts (${out.refused.slice(0, 3).join("; ")})` }, usage);
      if (out.cases.length === 0) return fail(`The examiner wrote no checks that the case format accepts (${out.refused.slice(0, 3).join("; ")}).`, usage);
      const gapNote = missing.rules.length || missing.contracts.length ? `no check covers ${[...(missing.rules.length ? [`rules ${missing.rules.join(", ")}`] : []), ...(missing.contracts.length ? [`contract checks ${missing.contracts.join(", ")}`] : [])].join(" and ")}` : "";
      if ((missing.rules.length || missing.contracts.length) && !options.advisory) {
        return fail(
          `No check covers ${[...(missing.rules.length ? [`rules ${missing.rules.join(", ")}`] : []), ...(missing.contracts.length ? [`contract checks ${missing.contracts.join(", ")}`] : [])].join(" and ")}; a rule is covered by a check or marked untestable with a reason.`,
          usage,
        );
      }

      // 2. The built app against every case; failures go back to the builder as names and rules, twice at most.
      const services = new CheckServices({
        model: async (request) => {
          const r = await models.chat("reader", { messages: [{ role: "system", content: request.system }, { role: "user", content: request.user }], ...(request.maxTokens ? { maxTokens: request.maxTokens } : {}) });
          return { text: r.text, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costUsd: r.costUsd };
        },
      });
      const address = await services.start();
      const runOptions = { tools, services, address, ...(options.appSandbox ? { sandbox: options.appSandbox } : {}), ...(options.stepTimeoutMs ? { stepTimeoutMs: options.stepTimeoutMs } : {}) };
      const results = new Map<string, { case: CheckCase; run: CaseRun; round: number }>();
      let rounds = 0;
      let flaky = 0;
      let bugs: BugResult[] = [];
      try {
        const rerun = async (list: CheckCase[], round: number, dir: string) => {
          const runs = await pool(list, options.concurrency ?? 4, async (c) => {
            let run = await runCase(c, { ...runOptions, appDir: dir });
            if (!run.passed) {
              // A model reads inside the app, so a failure is tried once more before the builder hears of it.
              const again = await runCase(c, { ...runOptions, appDir: dir });
              if (again.passed) flaky += 1;
              run = again;
            }
            return run;
          });
          list.forEach((c, i) => results.set(c.id, { case: c, run: runs[i]!, round }));
        };
        const failing = () => [...results.values()].filter((r) => !r.run.passed).map((r) => r.case);

        let copy = copyFresh(options, order.productId, 0, appDir);
        await rerun(cases, 0, copy);
        while (failing().length > 0 && rounds < (options.repairRounds ?? MAX_REPAIR_ROUNDS)) {
          if (ctx.stopping()) throw new StoppedError();
          rounds += 1;
          const bad = failing();
          const fixIssue = await repos.ensureIssue(order.productId.replace(/-[0-9a-f]{8}$/, ""), {
            title: `Fix failing checks (round ${rounds}, run ${order.runId})`,
            body: `${bad.length} checks failed. The harness's checks are not shown to the builder; their names and rules:\n\n${bad.map((c) => `- ${c.title} (rule ${c.rule})`).join("\n")}`,
          });
          const session = await runSession({
            ctx, options: { repos, agents: models }, dir: appDir, author: await repos.identity(), repoName: order.productId.replace(/-[0-9a-f]{8}$/, ""), branch: build.branch,
            issue: { title: `Fix failing checks (round ${rounds})`, body: "", rules: [], number: fixIssue.number }, label: `check/repair#${rounds}`, timeoutMs: 15 * 60_000,
            prompt: repairChecksPrompt(bad),
            summary: `Fix: ${bad.length} failing checks (round ${rounds})`,
            ledger: (line) => records.appendLedger(order.productId, { product_id: order.productId, order_id: order.orderId, run_id: order.runId, harness_commit: options.harnessCommit, ...line }),
          });
          if (session.agentError) return fail(`The builder could not repair the failing checks: ${session.agentError}`, usage);
          const tests = await runProductTests(appDir);
          if (!tests.ok) continue;
          copy = copyFresh(options, order.productId, rounds, appDir);
          await rerun(bad, rounds, copy);
        }
        const stillFailing = failing();
        if (stillFailing.length === 0 && options.plantedBugs !== false) {
          bugs = await runPlantedBugs({ options, cases, appDir: copy, runOptions, productId: order.productId });
        }
        const oracle = options.oracle && (options.oracle.client ?? /halden/i).test(order.clientName) ? await runOracle(cases, options.oracle, runOptions) : undefined;
        writeReport({ ctx, mold, out, cases, results, rounds, flaky, bugs, usage, stillFailing, records, oracle });
        if (options.advisory && (stillFailing.length > 0 || gapNote)) {
          const reason = [
            ...(stillFailing.length ? [`${stillFailing.length} of ${cases.length} checks still fail after ${rounds} repair rounds: ${stillFailing.slice(0, 5).map((c) => `${c.title} (rule ${c.rule})`).join("; ")}`] : []),
            ...(gapNote ? [gapNote] : []),
          ].join("; ");
          return release(ctx, options, appDir, { cases: cases.length, failing: stillFailing.map((c) => c.id), reason, rounds, passed: cases.length - stillFailing.length }, usage);
        }
        if (stillFailing.length > 0) {
          return fail(
            `${stillFailing.length} of ${cases.length} checks still fail after ${rounds} repair rounds: ${stillFailing.slice(0, 5).map((c) => `${c.title} (rule ${c.rule})`).join("; ")}.`,
            usage,
          );
        }
        const caught = bugs.filter((b) => b.caught).length;
        const tried = bugs.filter((b) => !b.skipped).length;
        // The gate releases only this commit: the one the checks passed on, after any repairs.
        const head = (await gitHead(appDir)).trim();
        const buildFile = records.buildPath(order.productId, buildKey(order));
        const record = JSON.parse(readFileSync(buildFile, "utf8")) as Record<string, unknown>;
        writeFileSync(buildFile, `${JSON.stringify({ ...record, commit: head, checked_commit: head, checks: { cases: cases.length, passed: true, repair_rounds: rounds, planted_caught: caught, planted_tried: tried } }, null, 2)}\n`);
        return {
          outcome: "passed",
          note: `All ${cases.length} checks pass (${out.cases.length} written by the examiner, the rest derived), ${rounds} repair rounds${flaky ? `, ${flaky} needed a second run` : ""}. Planted bugs caught: ${options.plantedBugs === false ? "not run" : `${caught} of ${tried}`}. Checks kept at ${checksPath}, outside the product repository.`,
          ...usageFigures(usage),
        };
      } finally {
        await services.close();
        rmSync(join(options.gateDir, safeName(order.productId)), { recursive: true, force: true });
      }
    },
  };
}

/**
 * The advisory gate's release: the build record names the current commit as the one checked, marked advisory with what
 * failed, so the deploy stage takes the best version after the repairs. The note says plainly that checks failed.
 */
async function release(
  ctx: StageContext,
  options: CheckOptions,
  appDir: string,
  r: { cases: number; failing: string[]; reason: string; rounds?: number; passed?: number },
  usage: Usage,
): Promise<StageResult> {
  const { order, records } = ctx;
  const head = (await gitHead(appDir)).trim();
  const buildFile = records.buildPath(order.productId, buildKey(order));
  const record = JSON.parse(readFileSync(buildFile, "utf8")) as Record<string, unknown>;
  const checks = { cases: r.cases, passed: false, advisory: true, passing: r.passed ?? 0, failing: r.failing, repair_rounds: r.rounds ?? 0, reason: r.reason };
  writeFileSync(buildFile, `${JSON.stringify({ ...record, commit: head, checked_commit: head, checks }, null, 2)}\n`);
  return {
    outcome: "passed",
    note: `ADVISORY GATE: released ${head.slice(0, 7)} although ${r.reason}. ${r.cases ? `${r.passed ?? 0} of ${r.cases} checks pass; each failure is in the checks report. ` : ""}Blocking is off by the developer's decision (HARNESS_GATE=blocking turns it on).`,
    ...usageFigures(usage),
  };
}

async function gitHead(dir: string): Promise<string> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve, reject) => execFile("git", ["rev-parse", "HEAD"], { cwd: dir }, (err, out) => (err ? reject(err) : resolve(out))));
}

function copyFresh(options: CheckOptions, productId: string, round: number, appDir: string): string {
  const to = join(options.gateDir, safeName(productId), `app-${round}`);
  rmSync(to, { recursive: true, force: true });
  return copyApp(appDir, to);
}

export function repairChecksPrompt(failing: readonly CheckCase[]): string {
  return [
    "The harness ran its checks against your product and these failed. You are told which check and which mold rule, not what the check does:",
    "",
    ...failing.map((c) => `- ${c.title} (rule ${c.rule}${c.contract ? `, ${c.contract.replace(/_/g, " ")}` : ""})`),
    "",
    "Read `mold/mold.md` for each rule named, find where `src/product.ts` does not follow it, fix it, add or update a test, and run `npm test` until it passes.",
    "Do not edit `runtime/`, `mold/` or `src/main.ts`.",
  ].join("\n");
}

async function runPlantedBugs(a: {
  options: CheckOptions;
  cases: CheckCase[];
  appDir: string;
  runOptions: Omit<Parameters<typeof runCase>[1], "appDir">;
  productId: string;
}): Promise<BugResult[]> {
  const source = readFileSync(join(a.appDir, "src/product.ts"), "utf8");
  const results: BugResult[] = [];
  for (const [i, bug] of plantedBugs(source).entries()) {
    const dir = join(a.options.gateDir, safeName(a.productId), `bug-${i}`);
    rmSync(dir, { recursive: true, force: true });
    copyApp(a.appDir, dir);
    if (!bug.apply(dir)) {
      results.push({ id: bug.id, describe: bug.describe, caught: false, caughtBy: [], skipped: "the edit does not apply to this app" });
      continue;
    }
    let stop = false;
    const caughtBy: string[] = [];
    let evidence: string | undefined;
    const runs = await pool(a.cases, a.options.concurrency ?? 4, async (c) => {
      if (stop) return undefined;
      const run = await runCase(c, { ...a.runOptions, appDir: dir });
      if (!run.passed) {
        // An app that cannot even start proves nothing about the checks: it is told apart below.
        caughtBy.push(c.id);
        evidence ??= `${c.id}: ${run.failures[0] ?? "failed"}`;
        stop = true;
      }
      return run;
    });
    const started = runs.some((r) => r && r.passed);
    const brokenApp = runs.every((r) => !r || (!r.passed && /could not be run|did not start|exited/.test(r.failures.join(" "))));
    results.push(
      brokenApp && runs.some(Boolean) && !started
        ? { id: bug.id, describe: bug.describe, caught: false, caughtBy: [], skipped: "the planted bug left the app unable to start", ...(evidence ? { evidence } : {}) }
        : { id: bug.id, describe: bug.describe, caught: caughtBy.length > 0, caughtBy, ...(evidence ? { evidence } : {}) },
    );
    rmSync(dir, { recursive: true, force: true });
  }
  return results;
}

export interface OracleResult {
  /** Cases the reference desk was run on, and the ids where it disagrees with what the case expects. */
  ran: number;
  disagreements: Array<{ case: string; rule: string; failures: string[] }>;
}

/** The reference desk as an oracle: where a generated case and the hand-written desk disagree, one of them is wrong. */
async function runOracle(cases: readonly CheckCase[], oracle: { command: readonly string[]; cwd: string }, runOptions: Omit<Parameters<typeof runCase>[1], "appDir">): Promise<OracleResult> {
  const plain = { ...runOptions };
  delete plain.sandbox;
  const runs = await pool(cases, 4, (c) => runCase(c, { ...plain, appDir: oracle.cwd, command: oracle.command }));
  const disagreements = cases.flatMap((c, i) => (runs[i]!.passed ? [] : [{ case: c.id, rule: c.rule, failures: runs[i]!.failures.slice(0, 3) }]));
  return { ran: cases.length, disagreements };
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]!);
      }
    }),
  );
  return out;
}

function coverage(mold: Mold, out: { cases: CheckCase[]; untestable: Array<{ rule: string; reason: string }>; notApplicable: Array<{ contract: string; reason: string }> }, all: CheckCase[]): string {
  const lines = ["# Check coverage", "", "| Rule | Checks |", "|---|---|"];
  for (const r of mold.rules) {
    const ids = all.filter((c) => c.rule === r.id).map((c) => c.id);
    const excuse = out.untestable.find((u) => u.rule === r.id);
    lines.push(`| ${r.id} ${r.title} | ${ids.length ? ids.join(", ") : excuse ? `untestable: ${excuse.reason}` : "**none**"} |`);
  }
  lines.push("", "## Contract checks", "");
  for (const c of ["approval_before_money", "exceeds_remaining", "minor_units", "merged_ticket", "hidden_instruction", "scheduled_job"]) {
    const ids = all.filter((x) => x.contract === c).map((x) => x.id);
    const na = out.notApplicable.find((n) => n.contract === c);
    lines.push(`- ${c}: ${ids.length ? ids.join(", ") : na ? `not applicable: ${na.reason}` : "**none**"}`);
  }
  return `${lines.join("\n")}\n`;
}

function writeReport(a: {
  ctx: StageContext;
  mold: Mold;
  out: { cases: CheckCase[]; untestable: Array<{ rule: string; reason: string }>; notApplicable: Array<{ contract: string; reason: string }>; refused: string[] };
  cases: CheckCase[];
  results: Map<string, { case: CheckCase; run: CaseRun; round: number }>;
  rounds: number;
  flaky: number;
  bugs: BugResult[];
  usage: Usage;
  stillFailing: CheckCase[];
  records: StageContext["records"];
  oracle?: OracleResult | undefined;
}): void {
  const { order } = a.ctx;
  const path = join(a.records.runsDir, "checks", safeName(order.productId), safeName(a.mold.version));
  mkdirSync(path, { recursive: true });
  const report = {
    product_id: order.productId,
    run_id: order.runId,
    mold_version: a.mold.version,
    checks: a.cases.map((c) => ({ id: c.id, title: c.title, rule: c.rule, contract: c.contract ?? null, money: c.money, passed: a.results.get(c.id)?.run.passed ?? false, round: a.results.get(c.id)?.round ?? null, failures: a.results.get(c.id)?.run.failures ?? [], answers: a.results.get(c.id)?.run.answers ?? [] })),
    coverage: a.mold.rules.map((r) => ({ rule: r.id, checks: a.cases.filter((c) => c.rule === r.id).map((c) => c.id), untestable: a.out.untestable.find((u) => u.rule === r.id)?.reason ?? null })),
    contract_not_applicable: a.out.notApplicable,
    refused_by_format: a.out.refused,
    repair_rounds: a.rounds,
    second_runs_needed: a.flaky,
    planted_bugs: a.bugs,
    oracle: a.oracle ?? null,
    examiner: { model: [...a.usage.models].join("+"), tokens: a.usage.tokens, cost_usd: a.usage.costUsd, cost_kind: [...a.usage.costKinds].join("+") },
  };
  writeFileSync(join(path, "checks-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  // After the gate the builder is done: the cases are kept with the records so a reader can see what was checked.
  const cases = join(a.records.runsDir, "checks", safeName(order.productId), safeName(a.mold.version), "cases.json");
  writeFileSync(cases, `${JSON.stringify({ cases: a.out.cases, untestable: a.out.untestable, not_applicable: a.out.notApplicable }, null, 2)}\n`);
}

function usageFigures(usage: Usage): Pick<StageResult, "harness" | "model" | "route" | "tokensIn" | "tokensOut" | "tokens" | "costUsd" | "costKind"> {
  return usage.figures();
}

function fail(note: string, usage?: Usage): StageResult {
  return { outcome: "failed", note, ...(usage ? usageFigures(usage) : {}) };
}
