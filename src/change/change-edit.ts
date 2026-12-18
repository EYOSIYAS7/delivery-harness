import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runProductTests, runSession, type BuildAgents, type ProductRepos, type SessionRecord } from "../build/implement-stage.js";
import { commitMessage, git } from "../build/workspace.js";
import { renderMold } from "../discovery/mold-schema.js";
import { errorMessage } from "../errors.js";
import type { Stage, StageContext, StageResult } from "../orders/order-pipeline.js";
import { buildKey, safeName } from "../records.js";
import type { VersionStore } from "../versions/version-store.js";
import { latestMold } from "./change-mold.js";
import { changePrompt, repairChangePrompt } from "./prompt.js";

export interface ChangeEditOptions {
  repos: ProductRepos | undefined;
  agents: BuildAgents | undefined;
  versions: VersionStore;
  buildsDir: string;
  harnessCommit: string;
  /** Sandbox for the product's own tests (see `runProductTests`). */
  testSandbox?: (cwd: string) => string[];
  runTests?: (dir: string) => Promise<{ ok: boolean; output: string }>;
  maxTurns?: number;
  sessionBudgetUsd?: number;
  sessionLimitMs?: number;
}

const DEFAULT_SESSION_LIMIT_MS = 6 * 60_000;

/**
 * Stage two of a change order on a built product: from the commit the live version runs, on a branch of its own, put the
 * updated mold in the working copy as the harness's commit, then let the builder (route `change_edit`) edit the product
 * under the issue the harness opened, with the same caps as a build. The product's own tests must pass (one repair).
 * The live version is never touched: only its working copy's branch moves.
 */
export function changeEditStage(options: ChangeEditOptions): Stage {
  return {
    name: "change-edit",
    state: "building",
    async run(ctx: StageContext): Promise<StageResult> {
      const { order, records } = ctx;
      const { repos, agents, versions } = options;
      if (!repos) return fail("The change has no GitHub App to push its commit with (GITHUB_APP_* is not set). The live version is unchanged.");
      if (!agents) return fail("The change has no model route for the change_edit stage. The live version is unchanged.");
      const live = versions.live(order.productId);
      const base = live ? versions.commitOf(order.productId, live) : undefined;
      const mold = latestMold(ctx);
      if (!live || !base) return fail(`${order.productId} has no live version to change. Nothing was changed.`);
      if (!mold || mold.order_id !== order.orderId) return fail("The change-mold stage left no mold for this order. The live version is unchanged.");

      const dir = join(options.buildsDir, safeName(order.productId));
      const repoName = order.productId.replace(/-[0-9a-f]{8}$/, "");
      const branch = `change/${safeName(order.orderId)}`;
      const author = await repos.identity();
      const identity = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
      const ledger = (line: Parameters<Parameters<typeof runSession>[0]["ledger"]>[0]) =>
        records.appendLedger(order.productId, { product_id: order.productId, order_id: order.orderId, run_id: order.runId, commit: options.harnessCommit, ...line });
      try {
        if (!existsSync(dir)) return fail(`The product's working copy is gone (${dir}). The live version is unchanged.`);
        await git(dir, ["checkout", "-q", "-f", "-B", branch, base]);
        await git(dir, ["clean", "-fdq"]);
        mkdirSync(join(dir, "mold"), { recursive: true });
        writeFileSync(join(dir, "mold", "mold.json"), `${JSON.stringify(mold, null, 2)}\n`);
        writeFileSync(join(dir, "mold", "mold.md"), renderMold(mold));
        await git(dir, ["add", "-A"], identity);
        await git(dir, ["commit", "-q", "-m", commitMessage(`harness: mold ${mold.version} (change order ${order.orderId})`, { run: order.runId, stage: "change_edit", harness: `delivery-harness ${options.harnessCommit.slice(0, 7)}` })], identity);
      } catch (err) {
        return fail(`The change could not start from the live commit ${base.slice(0, 7)} (${errorMessage(err)}). The live version is unchanged.`);
      }
      const moldCommit = (await git(dir, ["rev-parse", "HEAD"])).trim();
      const started = new Date();
      ledger({ stage: "change/harness", harness: "delivery-harness", model: "none", tokens: 0, cost_usd: 0, started_at: started.toISOString(), finished_at: new Date().toISOString(), duration_ms: 0, outcome: "passed", note: `harness: mold ${mold.version}`, product_commit: moldCommit });

      const changed = mold.rules.filter((r) => r.change?.order_id === order.orderId);
      const title = `Change: ${firstLine(order.requestText)}`;
      const issue = await repos.ensureIssue(repoName, { title, body: `${order.requestText}\n\nChanged rules: ${changed.map((r) => r.id).join(", ")}\n\nOrder: ${order.orderId}, run ${order.runId}` });
      const sessions: SessionRecord[] = [];
      const timeoutMs = options.sessionLimitMs ?? DEFAULT_SESSION_LIMIT_MS;
      const first = await runSession({
        ctx, options, route: "change_edit", dir, author, repoName, branch, issue: { title, body: "", rules: changed.map((r) => r.id), number: issue.number }, label: `change/#${issue.number}`, timeoutMs,
        prompt: changePrompt({ mold, changed, order: { orderId: order.orderId, requestText: order.requestText, virtualNow: order.virtualNow } }),
        summary: `Change: ${title.slice(8, 80)}`, ledger,
      });
      sessions.push(first);
      if (first.agentError) return fail(`The change edit failed: ${first.agentError}. The live version is unchanged.`);
      if (!first.commit) return fail("The change edit changed nothing. The live version is unchanged.");

      const test = options.runTests ?? ((d: string) => runProductTests(d, options.testSandbox));
      let tests = await test(dir);
      if (!tests.ok) {
        const fix = await repos.ensureIssue(repoName, { title: "Make the changed product's tests pass", body: `The tests failed after the change:\n\n\`\`\`\n${tests.output.slice(-1500)}\n\`\`\`\n\nRun: ${order.runId}` });
        const session = await runSession({
          ctx, options, route: "change_edit", dir, author, repoName, branch, issue: { title: "Make the changed product's tests pass", body: "", rules: [], number: fix.number }, label: `change/#${fix.number}`, timeoutMs,
          prompt: repairChangePrompt(tests.output), summary: "Fix: make the changed product's tests pass", ledger,
        });
        sessions.push(session);
        if (session.agentError) return fail(`The change repair failed: ${session.agentError}. The live version is unchanged.`);
        tests = await test(dir);
      }
      const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
      records.writeBuild(order.productId, buildKey(order), {
        repo: `${repoName}`,
        repo_url: repos.repoUrl(repoName),
        branch,
        commit: head,
        base_commit: base,
        change_order: order.orderId,
        mold_version: mold.version,
        changed_rules: changed.map((r) => r.id),
        issues: [{ number: issue.number, title, rules: changed.map((r) => r.id), url: issue.url }],
        sessions,
        tests_passed: tests.ok,
      });
      if (!tests.ok) return fail(`The changed product's tests failed after the repair: ${tests.output.slice(-400).replace(/\s+/g, " ")}. The live version is unchanged.`);
      return { outcome: "passed", note: `Changed ${repoName} on branch ${branch} from ${base.slice(0, 7)} to ${head.slice(0, 7)} for rules ${changed.map((r) => r.id).join(", ")}: ${sessions.length} sessions.` };
    },
  };
}

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0]!.slice(0, 100);
const fail = (note: string): StageResult => ({ outcome: "failed", note });

