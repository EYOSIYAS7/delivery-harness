import { errorMessage } from "../errors.js";
import { StoppedError, type Stage, type StageContext, type StageResult } from "../orders/order-pipeline.js";
import type { OrderState } from "../orders/order-store.js";
import type { DeskProcesses } from "../versions/desk-processes.js";
import type { VersionStore } from "../versions/version-store.js";

const HEALTH_RETRY_MS = 250;
/** Where the practice smoke test posts: the channel the brief names, in the practice copy. */
const SMOKE_CHANNEL = "#refund-approvals";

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
}

/** The release record `mark_build_complete` sends (Factory contract v1). */
export type ReleaseRecord = {
  product_id: string;
  version: string;
  repo_url: string;
  commit_sha: string;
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
      return buildStage(options);
    }),
    stoppableStage("test-decisions", "testing", async () => decisionTests(options.desks)),
    stoppableStage("test-practice-reset", "testing", async (ctx) => {
      await ctx.world.call("practice_reset", {});
      return passed("Practice services reset.");
    }),
    stoppableStage("test-practice-smoke", "testing", practiceSmoke),
    stoppableStage("deploy-health", "deploying", async (ctx) => startAndCheckHealth(options, ctx)),
    stoppableStage("deploy-release", "deploying", async (ctx) => release(options, ctx)),
  ];
}

function stoppableStage(name: string, state: OrderState, run: (ctx: StageContext) => Promise<StageResult>): Stage {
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
  const version = versions.versionOf(orderId);
  if (version === undefined || versions.live(productId) !== version) return;
  versions.setLive(productId, undefined);
  await desks.stop(productId, version);
}

/** The reference desk needs no build; this stage checks the release can name the code that runs. */
function buildStage({ commit, repoUrl, checkSource }: GateOptions): StageResult {
  const refuse = (why: string) => failed(`Refusing to release: ${why}, so a release record could not honestly name the code that runs.`);
  if (commit === "unknown") return refuse("the harness commit is unknown");
  if (!repoUrl) return refuse("the harness has no repository URL (set HARNESS_REPO_URL)");
  const mismatch = checkSource();
  if (mismatch) return refuse(mismatch);
  return passed(`No build: the reference desk (interim scaffolding) runs from harness commit ${commit}.`);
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
 * Against the practice copy with the factory token: read an order, post to team chat, and post again
 * with the same idempotency key to confirm the repeat is not acted on twice.
 */
async function practiceSmoke(ctx: StageContext): Promise<StageResult> {
  const { order, world } = ctx;
  const found = await world.call("payments_find_orders", {});
  const orderId = firstString(found, "order_id");
  if (!orderId) return failed(`The practice copy's payments_find_orders named no order: ${JSON.stringify(found).slice(0, 200)}`);
  const practiceOrder = await world.call("payments_get_order", { order_id: orderId });
  if (!practiceOrder || typeof practiceOrder !== "object") return failed(`payments_get_order answered no order for ${orderId}.`);

  const post = {
    channel: SMOKE_CHANNEL,
    text: `Harness gate smoke test for ${order.productId} (practice copy; please ignore).`,
    idempotency_key: `${order.productId}:gate:teamchat_post:${order.orderId}`,
  };
  const first = await world.call("teamchat_post", post);
  const second = await world.call("teamchat_post", post);
  const firstId = postId(first);
  const secondId = postId(second);
  if (firstId === undefined || secondId === undefined) {
    return failed(
      `Practice smoke test: could not tell whether a repeated idempotency key was acted on once; team chat answered ` +
        `${JSON.stringify(first).slice(0, 120)} and ${JSON.stringify(second).slice(0, 120)} with no post id.`,
    );
  }
  if (firstId !== secondId) {
    return failed(
      `Practice smoke test: a repeated idempotency key was acted on twice (team chat posts ${String(firstId)} and ${String(secondId)}).`,
    );
  }
  return passed(`Practice smoke test passed: read order ${orderId}; a team chat post repeated with its idempotency key was acted on once.`);
}

async function startAndCheckHealth({ versions, desks, commit, healthWaitMs }: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { productId, orderId } = ctx.order;
  const version = versions.versionFor(productId, orderId, commit);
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

async function release({ versions, desks, repoUrl, commit }: GateOptions, ctx: StageContext): Promise<StageResult> {
  const { productId, orderId } = ctx.order;
  const version = versions.versionFor(productId, orderId, commit);
  const problem = await desks.health(productId, version);
  if (problem) {
    await desks.stop(productId, version);
    return failed(`Version ${version} is no longer healthy: ${problem}.`);
  }

  const record: ReleaseRecord = { product_id: productId, version, repo_url: repoUrl, commit_sha: commit, notes: RELEASE_NOTES };
  // Deliveries start with the shift, which mark_build_complete starts: point at the version first.
  const previous = versions.live(productId);
  versions.setLive(productId, version);
  try {
    await ctx.world.call("mark_build_complete", await markBuildCompleteArgs(ctx, record));
  } catch (err) {
    versions.setLive(productId, previous);
    await desks.stop(productId, version);
    return failed(`mark_build_complete failed: ${errorMessage(err)}`);
  }
  return { outcome: "passed", note: `Version ${version} is live; the build is marked complete.`, release: record };
}

/**
 * The world's own schema says how the release record is passed: as a `release` object, or as
 * top-level fields. `order_id` is added when the schema has it (the schema is not published yet).
 */
async function markBuildCompleteArgs(ctx: StageContext, record: ReleaseRecord): Promise<Record<string, unknown>> {
  const tool = (await ctx.world.listTools()).find((t) => t.name === "mark_build_complete");
  const properties = tool?.inputSchema.properties ?? {};
  const args: Record<string, unknown> = "release" in properties ? { release: record } : { ...record };
  if ("order_id" in properties) args.order_id = ctx.order.orderId;
  return args;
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
function postId(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  for (const key of ["message_id", "post_id", "id"]) if (typeof r[key] === "string" || typeof r[key] === "number") return String(r[key]);
  return undefined;
}
