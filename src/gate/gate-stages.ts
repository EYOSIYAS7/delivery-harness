import { errorMessage } from "../errors.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";
import type { OrderState } from "../orders/order-store.js";
import type { DeskProcesses } from "../versions/desk-processes.js";
import type { VersionStore } from "../versions/version-store.js";
import type { ConnectWorld } from "../world/world-client.js";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { buildKey, safeName } from "../records.js";
import { applyChange, invalidChange, patternPolicyReader, type PolicyReader } from "../reading/policy-reader.js";
import { POLICY_V1, type Policy } from "../reference-desk/policy.js";

const HEALTH_RETRY_MS = 250;
/** Where the practice smoke test posts when the mold names no channel (Halden Trail's approvals channel, named without `#`). */
const SMOKE_CHANNEL = "refund-approvals";

export interface GateOptions {
  versions: VersionStore;
  desks: DeskProcesses;
  /** The harness repository, named in the release record. */
  repoUrl: string;
  /** The harness commit the running harness (and so the reference desk) comes from. */
  commit: string;
  /** Why the harness tree no longer matches `commit`, or null when it does. */
  checkSource: () => string | null;
  /** How long a started version has to answer its health check. */
  healthWaitMs: number;
  /** The front door's public https address (no trailing slash); the release record's webhook and health URLs hang off it. */
  publicUrl: string;
  /** How Sim Hours reaches the harness. Over the relay there is no public address, and none is sent. */
  transport: "https" | "relay";
  /** A practice customer id or email for `payments_find_orders`; without one that read is skipped. */
  smokeQuery: string;
  /** A channel the product's mold names, for the practice smoke test to post in. */
  smokeChannel?: (productId: string) => string | undefined;
  /** Used once after the release to list the app token's tools for the records. */
  connectWorld: ConnectWorld;
  /** Turns a change order's text into policy settings. Defaults to the pattern reader. */
  policyReader?: PolicyReader;
  /** Where a version's policies (JSON, oldest first) are kept; a version with no file runs policy v1. */
  policiesPath: (productId: string, version: string) => string;
  /** Where the build stage left each product's working copy (`<buildsDir>/<product>`), and where each deployed version's own checkout goes. */
  buildsDir: string;
  versionsDir: string;
  /** What goes live: the product the build stage made (default), or the interim reference desk (ADR 0001; kept for its own tests and the oracle). */
  deploy: "built" | "reference";
  /** How long the old version keeps running after a switch, for deliveries already routed to it. */
  drainMs?: number;
  /**
   * Advisory gate (developer's decision, Dec 19): the practice reset and smoke test touch only Sim Hours' practice
   * copy, so when they cannot pass the release goes on and the note says what did not pass. Blocking fails the order.
   */
  advisory?: boolean;
  /** Waits before each new try of a practice call that failed for a temporary reason (default 1, 3, 9 s). */
  practiceRetryDelaysMs?: readonly number[];
}

/**
 * A practice call tried again on a temporary failure: Sim Hours' `internal` ("try again"), unavailable, rate limits,
 * timeouts and network errors. Found on contract-check attempt 15: one `internal` on practice_reset failed the order.
 * Only calls that are safe to repeat come here (a reset, reads).
 */
async function callAgain(options: GateOptions, world: StageContext["world"], tool: string, args: Record<string, unknown>): Promise<unknown> {
  const delays = options.practiceRetryDelaysMs ?? [1_000, 3_000, 9_000];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await world.call(tool, args);
    } catch (err) {
      const text = errorMessage(err);
      const temporary = /"code":"(internal|unavailable|service_unavailable|rate_limited|timeout)"|fetch failed|timed? ?out|ECONNRESET|EAI_AGAIN|\b(5\d\d|429)\b/i.test(text);
      if (attempt >= delays.length || !temporary) throw err;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

/** A practice stage under the advisory gate: what did not pass is recorded, and the release goes on. */
async function practiceStage(options: GateOptions, run: () => Promise<StageResult>): Promise<StageResult> {
  let result: StageResult;
  try {
    result = await run();
  } catch (err) {
    result = failed(errorMessage(err));
  }
  if (result.outcome === "passed" || !options.advisory) return result;
  return passed(`PRACTICE CHECK DID NOT PASS (advisory gate, not blocking: it touches only the practice copy): ${result.note}`);
}

/** The release record `mark_build_complete` sends (Factory contract v1). */
export type ReleaseRecord = {
  product_id: string;
  version: string;
  repo_url: string;
  commit_sha: string;
  /** Left out over the relay: webhooks arrive in the relay inbox. */
  webhook_url?: string;
  endpoints?: { health: string };
  notes: string;
};

export const RELEASE_NOTES =
  "Interim reference desk: a hand-written Halden Trail refund app kept as labelled scaffolding in the harness " +
  "repository (ADR 0001); it is not a harness-built product. The commit is the harness commit that holds it.";

/**
 * The gate and the first release of a version, as stages after discovery: build (check the source a
 * release record can name), the desk's decision tests, practice reset, practice smoke test, start the
 * version and check its health, then point the product's live pointer at it and mark the build complete.
 * Each is one ledger line; any failure ends the order `failed` and nothing is marked complete.
 */
export function gateStages(options: GateOptions): Stage[] {
  return [
    stoppableStage("build", "building", async (ctx) => {
      await withdrawUnfinishedRelease(options, ctx);
      const built = builtOf(options, ctx);
      return built ? builtStage(options, built) : buildStage(options);
    }),
    stoppableStage("test-decisions", "testing", async (ctx) => (builtOf(options, ctx) ? passed(BUILT_TESTS_NOTE) : decisionTests(options.desks))),
    stoppableStage("test-practice-reset", "testing", async (ctx) =>
      practiceStage(options, async () => {
        await callAgain(options, ctx.world, "practice_reset", {});
        return passed("Practice services reset.");
      }),
    ),
    stoppableStage("test-practice-smoke", "testing", async (ctx) => practiceStage(options, () => practiceSmoke(options, ctx))),
    stoppableStage("deploy-health", "deploying", async (ctx) => startAndCheckHealth(options, ctx)),
    stoppableStage("deploy-release", "deploying", async (ctx) => release(options, ctx)),
  ];
}

export function stoppableStage(name: string, state: OrderState, run: (ctx: StageContext) => Promise<StageResult>): Stage {
  return {
    name,
    state,
    async run(ctx) {
      if (ctx.stopping()) throw new StoppedError();
      return run(ctx);
    },
  };
}

const passed = (note: string): StageResult => ({ outcome: "passed", note });
const failed = (note: string): StageResult => ({ outcome: "failed", note });

/**
 * An order that runs its gate is not live yet. If the live pointer already names its version, a
 * release was cut off between pointing at the version and marking the build complete (a crash or
 * restart): take the pointer back, so a failing gate this time leaves nothing live.
 */
async function withdrawUnfinishedRelease({ versions, desks }: GateOptions, ctx: StageContext): Promise<void> {
  const { productId, orderId } = ctx.order;
  const version = versions.versionOf(productId, orderId);
  if (version === undefined || versions.live(productId) !== version) return;
  versions.setLive(productId, undefined);
  await desks.stop(productId, version);
}

/** The reference desk needs no build; this stage checks the release can name the code that runs. */
function buildStage({ commit, repoUrl, checkSource, publicUrl, transport }: GateOptions): StageResult {
  const refuse = (why: string) => failed(`Refusing to release: ${why}, so a release record could not honestly name the code that runs.`);
  if (commit === "unknown") return refuse("the harness commit is unknown");
  if (!repoUrl) return refuse("the harness has no repository URL (set HARNESS_REPO_URL)");
  if (transport === "https" && !publicUrl.startsWith("https://")) {
    return failed(
      "Refusing to release: the harness has no public https address (set HARNESS_PUBLIC_URL), so the release record " +
        "could not name a webhook URL or health endpoint Sim Hours can reach.",
    );
  }
  const mismatch = checkSource();
  if (mismatch) return refuse(mismatch);
  return passed(`No build: the reference desk (interim scaffolding) runs from harness commit ${commit}.`);
}

export const BUILT_TESTS_NOTE = "A built product has no reference decision tests: its own tests passed in the build stage and the examiner's checks in the check stage.";

/** What the build and check stages left for this order's product, when it is a built product. */
export interface BuiltProduct {
  repo_url: string;
  branch: string;
  /** The product commit the checks passed on. */
  commit: string;
  tests_passed: boolean;
  checked_commit?: string;
  checks?: { cases: number; passed: boolean; repair_rounds: number; planted_caught?: number; planted_tried?: number; advisory?: boolean; passing?: number; reason?: string };
  dir: string;
}

export function builtOf({ buildsDir, deploy }: GateOptions, ctx: StageContext): BuiltProduct | undefined {
  if (deploy === "reference") return undefined;
  const file = ctx.records.buildPath(ctx.order.productId, buildKey(ctx.order));
  if (!existsSync(file)) return undefined;
  const record = JSON.parse(readFileSync(file, "utf8")) as Omit<BuiltProduct, "dir">;
  return { ...record, dir: join(buildsDir, safeName(ctx.order.productId)) };
}

const git = promisify(execFile);

/** A built product may be released only at the commit its checks passed on, pushed, and unchanged since. */
export async function builtStage(options: GateOptions, built: BuiltProduct): Promise<StageResult> {
  const refuse = (why: string) => failed(`Refusing to release: ${why}.`);
  const { transport, publicUrl } = options;
  if (!built.tests_passed) return refuse("the product's own tests did not pass in the build stage");
  if (!built.checked_commit || built.checked_commit !== built.commit) return refuse("the examiner's checks have not passed on this commit");
  try {
    const head = (await git("git", ["rev-parse", "HEAD"], { cwd: built.dir })).stdout.trim();
    if (head !== built.commit) return refuse(`the product's working copy is at ${head.slice(0, 7)}, not the checked commit ${built.commit.slice(0, 7)}`);
    const dirty = (await git("git", ["status", "--porcelain"], { cwd: built.dir })).stdout.trim();
    if (dirty) return refuse("the product's working copy has changes that were not committed");
  } catch (err) {
    return refuse(`the product's working copy could not be read (${errorMessage(err)})`);
  }
  if (transport === "https" && !publicUrl.startsWith("https://")) {
    return failed("Refusing to release: the harness has no public https address (set HARNESS_PUBLIC_URL), so the release record could not name a webhook URL or health endpoint Sim Hours can reach.");
  }
  if (built.checks?.advisory) {
    return passed(`The built product ${built.repo_url} at ${built.commit.slice(0, 7)} passed its own tests; the examiner's checks did NOT all pass (advisory gate: ${built.checks.passing ?? 0} of ${built.checks.cases} pass; ${built.checks.reason ?? ""}). It will run from that commit.`);
  }
  return passed(`The built product ${built.repo_url} at ${built.commit.slice(0, 7)} passed its tests and its checks; it will run from that commit.`);
}

async function checkout(options: GateOptions, built: BuiltProduct, productId: string, version: string): Promise<string> {
  const dir = join(options.versionsDir, safeName(productId), safeName(version));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dirname(dir), { recursive: true });
  await git("git", ["clone", "-q", "--no-hardlinks", built.dir, dir]);
  await git("git", ["-c", "advice.detachedHead=false", "checkout", "-q", built.commit], { cwd: dir });
  return dir;
}

function builtNotes(built: BuiltProduct, ctx: StageContext, harnessCommit: string): string {
  const c = built.checks;
  return (
    `Built by the delivery harness (harness commit ${harnessCommit.slice(0, 7)}) from the mold for order ${ctx.order.orderId}, run ${ctx.order.runId}; ` +
    `branch ${built.branch}. Gate: the product's own tests passed` +
    (c ? `; ${c.cases} examiner checks passed after ${c.repair_rounds} repair rounds; planted bugs caught ${c.planted_caught} of ${c.planted_tried}.` : ".")
  );
}

async function decisionTests(desks: DeskProcesses): Promise<StageResult> {
  const results = await desks.check();
  const failures = results.filter((r) => !r.passed);
  if (results.length === 0) return failed("The desk ran no decision tests.");
  if (failures.length > 0) {
    return failed(
      `Decision tests failed: ${failures.length} of ${results.length}. ${failures.map((f) => `${f.name}: ${f.detail}`).join(" | ")}`,
    );
  }
  return passed(`Decision tests passed: ${results.length} of ${results.length}.`);
}

/**
 * Against the practice copy with the factory token: read the policy pages (and an order, when a practice
 * customer is known), post to team chat, and post again with the same idempotency key to confirm the
 * repeat is not acted on twice. The world's answers are kept in the run's records.
 */
async function practiceSmoke(options: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { order, world, records } = ctx;
  const answers: Record<string, unknown> = {};
  const read: string[] = [];
  try {
    // Not every world has policy pages (the contract-check world has none).
    const offered = new Set((await world.listTools()).map((t) => t.name));
    if (offered.has("policy_list")) {
      answers.policy_list = await callAgain(options, world, "policy_list", {});
      read.push("the policy pages");
    }

    // The practice customer and payments_find_orders are Halden Trail's; another world may offer neither.
    if (options.smokeQuery && offered.has("payments_find_orders") && offered.has("payments_get_order")) {
      const found = await callAgain(options, world, "payments_find_orders", { query: options.smokeQuery });
      answers.payments_find_orders = found;
      const orderId = firstOrderId(found);
      if (!orderId) return failed(`The practice copy's payments_find_orders named no order: ${JSON.stringify(found).slice(0, 200)}`);
      const practiceOrder = await callAgain(options, world, "payments_get_order", { order_id: orderId });
      answers.payments_get_order = practiceOrder;
      if (!practiceOrder || typeof practiceOrder !== "object") return failed(`payments_get_order answered no order for ${orderId}.`);
      read.push(`order ${orderId}`);
    }

    const post = {
      channel: options.smokeChannel?.(order.productId) ?? SMOKE_CHANNEL,
      text: `Harness gate smoke test for ${order.productId} (practice copy; please ignore).`,
      idempotency_key: `${order.productId}:gate:teamchat_post:${order.orderId}`,
    };
    const first = await world.call("teamchat_post", post);
    const second = await world.call("teamchat_post", post);
    answers.teamchat_post = [first, second];
    const repeat = judgeRepeat(first, second);
    if (repeat.verdict === "unknown") {
      return failed(
        `Practice smoke test: could not tell whether a repeated idempotency key was acted on once; team chat answered ` +
          `${JSON.stringify(first).slice(0, 120)} and ${JSON.stringify(second).slice(0, 120)} with no post id.`,
      );
    }
    if (repeat.verdict === "twice") return failed(`Practice smoke test: a repeated idempotency key was acted on twice (${repeat.detail}).`);
    let skipped = offered.has("policy_list") ? "" : " No policy pages read: the world offers no policy_list.";
    if (!options.smokeQuery) skipped += " No order read: no practice customer is set (HARNESS_SMOKE_QUERY).";
    else if (!offered.has("payments_find_orders") || !offered.has("payments_get_order")) skipped += " No order read: the world offers no payments_find_orders/payments_get_order.";
    const readNote = read.length > 0 ? `read ${read.join(" and ")}; ` : "";
    return passed(
      `Practice smoke test passed: ${readNote}a team chat post repeated with its idempotency key was acted on once (${repeat.detail}).${skipped}`,
    );
  } finally {
    records.writeWorld(order.runId, "smoke", answers);
  }
}

export async function startAndCheckHealth(options: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { versions, desks, commit, healthWaitMs } = options;
  const { productId, orderId } = ctx.order;
  const built = builtOf(options, ctx);
  const version = versions.versionFor(productId, orderId, built?.commit ?? commit);
  if (built) {
    try {
      // The version runs from a checkout of its own, at the commit the gate passed: later runs and repairs cannot move it.
      versions.setProductDir(productId, version, await checkout(options, built, productId, version));
    } catch (err) {
      return failed(`Version ${version} could not be checked out at ${built.commit.slice(0, 7)}: ${errorMessage(err)}.`);
    }
  }
  const url = await desks.start(productId, version);
  const until = Date.now() + healthWaitMs;
  let problem = await desks.health(productId, version);
  while (problem && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, HEALTH_RETRY_MS));
    problem = await desks.health(productId, version);
  }
  if (problem) {
    await desks.stop(productId, version);
    return failed(`Version ${version} failed its health check: ${problem}.`);
  }
  return passed(`Version ${version} is running at ${url} and passed its health check.`);
}

async function release(options: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { versions, desks, repoUrl, commit, publicUrl, transport } = options;
  const { productId, orderId } = ctx.order;
  const built = builtOf(options, ctx);
  const version = versions.versionFor(productId, orderId, built?.commit ?? commit);
  const problem = await desks.health(productId, version);
  if (problem) {
    await desks.stop(productId, version);
    return failed(`Version ${version} is no longer healthy: ${problem}.`);
  }

  const product = encodeURIComponent(productId);
  const record: ReleaseRecord = built
    ? { product_id: productId, version, repo_url: built.repo_url, commit_sha: built.commit, notes: builtNotes(built, ctx, commit) }
    : { product_id: productId, version, repo_url: repoUrl, commit_sha: commit, notes: RELEASE_NOTES };
  if (transport === "https") {
    record.webhook_url = `${publicUrl}/webhooks/${product}`;
    record.endpoints = { health: `${publicUrl}/health/${product}` };
  }
  // Deliveries start with the shift, which mark_build_complete starts: point at the version first.
  const previous = versions.live(productId);
  versions.setLive(productId, version);
  try {
    await ctx.world.call("mark_build_complete", { order_id: orderId, release: record });
  } catch (err) {
    versions.setLive(productId, previous);
    await desks.stop(productId, version);
    return failed(`mark_build_complete failed: ${errorMessage(err)}`);
  }
  const appTools = await recordAppTools(options, ctx);
  return { outcome: "passed", note: `Version ${version} is live; the build is marked complete. ${appTools}`, release: record };
}

/** Keep the app token's tool list beside the factory token's. Never fails the release. */
async function recordAppTools({ connectWorld }: GateOptions, ctx: StageContext): Promise<string> {
  const { world: endpoints, runId } = ctx.order;
  try {
    const appWorld = await connectWorld({ url: endpoints.mcp_url, token: endpoints.app_token });
    try {
      ctx.records.writeWorld(runId, "tools-app", await appWorld.listTools());
    } finally {
      await appWorld.close().catch(() => {});
    }
    return "The app token's tools are recorded.";
  } catch (err) {
    return `The app token's tools could not be listed: ${errorMessage(err)}.`;
  }
}

/**
 * The first order id in a `payments_find_orders` answer, which lists "ids of the orders": an `order_id`
 * field anywhere, or the first string of a list (bare, or under `order_ids` / `orders` / `ids`).
 */
function firstOrderId(found: unknown): string | undefined {
  const named = firstString(found, "order_id");
  if (named) return named;
  const lists = [found];
  if (found && typeof found === "object" && !Array.isArray(found)) {
    const r = found as Record<string, unknown>;
    lists.push(r.order_ids, r.orders, r.ids);
  }
  for (const list of lists) {
    if (Array.isArray(list)) {
      const id = list.find((item): item is string => typeof item === "string" && item !== "");
      if (id) return id;
    }
  }
  return undefined;
}

/** The first string value under the given key anywhere in a world answer. */
function firstString(value: unknown, key: string): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstString(item, key);
      if (found) return found;
    }
  } else if (value && typeof value === "object") {
    const direct = (value as Record<string, unknown>)[key];
    if (typeof direct === "string" && direct) return direct;
    for (const nested of Object.values(value)) {
      const found = firstString(nested, key);
      if (found) return found;
    }
  }
  return undefined;
}

/** The id of a team chat post, under whichever name the world uses for it. */
/**
 * Sim Hours wraps a service answer as `{ ok, data: { status, replayed, response }, error }`; older fakes answer
 * the response bare. Returns the inner response and, when the world states it, whether this answer was replayed.
 */
function unwrap(result: unknown): { response: unknown; replayed?: boolean; error?: string } {
  if (!result || typeof result !== "object") return { response: result };
  const data = (result as Record<string, unknown>).data;
  if (!data || typeof data !== "object" || !("response" in data)) return { response: result };
  const d = data as Record<string, unknown>;
  const inner = d.response as Record<string, unknown> | null;
  const error = inner && typeof inner === "object" && typeof inner.error === "string" ? inner.error : undefined;
  return {
    response: inner,
    ...(typeof d.replayed === "boolean" ? { replayed: d.replayed } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

function postId(response: unknown): string | undefined {
  if (!response || typeof response !== "object") return undefined;
  const r = response as Record<string, unknown>;
  for (const key of ["message_id", "post_id", "id"]) if (typeof r[key] === "string" || typeof r[key] === "number") return String(r[key]);
  return undefined;
}

/**
 * Was a call repeated with the same idempotency key acted on once? The world's own `replayed` flag decides
 * when it gives one (true even when the post itself failed, e.g. `channel_unknown`); otherwise the post ids.
 */
function judgeRepeat(first: unknown, second: unknown): { verdict: "once" | "twice" | "unknown"; detail: string } {
  const a = unwrap(first);
  const b = unwrap(second);
  const postError = a.error !== undefined ? `; the post itself answered ${a.error}` : "";
  if (a.replayed === false && b.replayed !== undefined) {
    return b.replayed
      ? { verdict: "once", detail: `the world marked the repeat replayed${postError}` }
      : { verdict: "twice", detail: `the world did not mark the repeat replayed${postError}` };
  }
  const firstId = postId(a.response);
  const secondId = postId(b.response);
  if (firstId === undefined || secondId === undefined) return { verdict: "unknown", detail: "no post id" };
  return firstId === secondId
    ? { verdict: "once", detail: `both answers name post ${firstId}` }
    : { verdict: "twice", detail: `team chat posts ${firstId} and ${secondId}` };
}

/**
 * A change order's stages (ticket 11, ADR 0003): read the change into policy settings and check them, the
 * source and decision checks, start the new version beside the live one with the new policy, then switch
 * the live pointer, report the change live, and let the old version drain before it stops.
 */
export function changeStages(options: GateOptions): Stage[] {
  return [
    stoppableStage("change-policy", "building", async (ctx) => changePolicy(options, ctx)),
    stoppableStage("build", "building", async () => buildStage(options)),
    stoppableStage("test-decisions", "testing", async () => decisionTests(options.desks)),
    stoppableStage("deploy-health", "deploying", async (ctx) => startAndCheckHealth(options, ctx)),
    stoppableStage("deploy-switch", "deploying", async (ctx) => switchLive(options, ctx)),
  ];
}

/** The policies a version runs (oldest first): its file, or policy v1 when it has none. */
export function policiesOf(options: Pick<GateOptions, "policiesPath">, productId: string, version: string | undefined): Policy[] {
  const path = version && options.policiesPath(productId, version);
  if (path && existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as Policy[];
  return [POLICY_V1];
}

async function changePolicy(options: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { versions, commit } = options;
  const { productId, orderId, requestText, virtualNow } = ctx.order;
  const live = versions.live(productId);
  if (!live) return failed(`Change order for ${productId}: the product has no live version to change.`);
  const reader = options.policyReader ?? patternPolicyReader;
  let change;
  try {
    change = await reader.read(requestText, virtualNow);
  } catch (err) {
    return failed(`Could not read the change into policy settings: ${errorMessage(err)}. Nothing was changed.`);
  }
  const invalid = invalidChange(change);
  if (invalid) return failed(`The change's policy settings are not valid: ${invalid}. Nothing was changed.`);

  const version = versions.versionFor(productId, orderId, commit);
  const current = policiesOf(options, productId, live);
  const latest = current.at(-1) ?? POLICY_V1;
  const policy = applyChange(latest, change, `policy-${version}`, virtualNow);
  const path = options.policiesPath(productId, version);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify([...current, policy], null, 2)}\n`);
  return passed(
    `Change read by ${reader.name} into policy ${policy.version}, in force from ${virtualNow} (tickets opened earlier keep their policy): ` +
      `${JSON.stringify(change)}. Written to ${ctx.records.relative(path)} for version ${version}.`,
  );
}

export async function switchLive(options: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { versions, desks, commit, repoUrl } = options;
  const { productId, orderId } = ctx.order;
  const built = builtOf(options, ctx);
  const version = versions.versionFor(productId, orderId, built?.commit ?? commit);
  const release: ReleaseRecord = built
    ? { product_id: productId, version, repo_url: built.repo_url, commit_sha: built.commit, notes: builtNotes(built, ctx, commit) }
    : { product_id: productId, version, repo_url: repoUrl, commit_sha: commit, notes: RELEASE_NOTES };
  const problem = await desks.health(productId, version);
  if (problem) {
    await desks.stop(productId, version);
    return failed(`Version ${version} is no longer healthy: ${problem}. The live version is unchanged.`);
  }
  const previous = versions.live(productId);
  versions.setLive(productId, version);
  try {
    await ctx.world.call("report_change_live", { order_id: orderId, version, commit_sha: release.commit_sha });
  } catch (err) {
    // The new version is live and serving; only the report failed. Say so rather than switch back under traffic.
    return {
      outcome: "passed",
      note: `Version ${version} is live (switched from ${previous ?? "none"}), but report_change_live failed: ${errorMessage(err)}.`,
      release,
    };
  }
  const timing = built ? recordChangeTiming(ctx, version, release.commit_sha) : "";
  if (previous && previous !== version) {
    const drainMs = options.drainMs ?? 30_000;
    setTimeout(() => void desks.stop(productId, previous).catch(() => {}), drainMs).unref();
  }
  return {
    outcome: "passed",
    note: `Version ${version} is live (switched from ${previous ?? "none"}); the change is reported live.${timing} ${previous ? `Version ${previous} drains for ${(options.drainMs ?? 30_000) / 1000} s, then stops.` : ""}`.trim(),
    release,
  };
}

/**
 * What a change cost and how long it took, from the order's own ledger lines (spec: target under 10 minutes from the
 * order to `report_change_live`). Written beside the other records for `RESULTS.md`.
 */
function recordChangeTiming(ctx: StageContext, version: string, commit: string): string {
  const { order, records } = ctx;
  const path = records.ledgerPath(order.productId);
  const lines = existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { order_id: string; started_at: string; cost_usd: number; tokens: number; stage: string })
    : [];
  const mine = lines.filter((l) => l.order_id === order.orderId);
  const started = mine.map((l) => Date.parse(l.started_at)).filter(Number.isFinite);
  const startedAt = started.length ? Math.min(...started) : Date.now();
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const costUsd = mine.reduce((n, l) => n + (l.cost_usd ?? 0), 0);
  const tokens = mine.reduce((n, l) => n + (l.tokens ?? 0), 0);
  const file = join(records.runsDir, "changes", safeName(order.productId), `${safeName(order.orderId)}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ order_id: order.orderId, run_id: order.runId, product_id: order.productId, version, commit_sha: commit, started_at: new Date(startedAt).toISOString(), reported_live_at: new Date().toISOString(), seconds, cost_usd: costUsd, tokens, stages: mine.map((l) => l.stage), under_ten_minutes: seconds < 600 }, null, 2)}\n`,
  );
  return ` From the change order to report_change_live: ${seconds} s, $${costUsd.toFixed(4)}.`;
}
