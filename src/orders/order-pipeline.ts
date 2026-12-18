import { createHash } from "node:crypto";
import { errorMessage } from "../errors.js";
import type { Records } from "../records.js";
import type { ConnectWorld, WorldClient } from "../world/world-client.js";
import type { Order, OrderState, OrderStore, SubmitOrderInput } from "./order-store.js";

/** What a stage gets to work with. The world client carries the factory token. */
export interface StageContext {
  order: Order;
  world: WorldClient;
  /** Opens a world connection with any token (the app token, for the tool list a built app will see). */
  connectWorld: ConnectWorld;
  records: Records;
  /** True once the harness is shutting down; a stage stops at its next safe point by throwing `StoppedError`. */
  stopping(): boolean;
}

export interface StageResult {
  outcome: "passed" | "failed";
  note: string;
  /** The coding harness the stage was routed to ("delivery-harness" when the harness does it itself). */
  harness?: string;
  model?: string;
  /** The route(s) the model calls went through, and what they cost in tokens (in and out) and dollars, of which kind. */
  route?: string;
  tokensIn?: number;
  tokensOut?: number;
  /** Total tokens, when a stage knows no split. */
  tokens?: number;
  costUsd?: number;
  costKind?: string;
  /** Set by the stage that makes the order live. */
  release?: unknown;
}

export interface Stage {
  name: string;
  /** The `order_status` state while this stage runs. */
  state: OrderState;
  run(ctx: StageContext): Promise<StageResult>;
}

export class StoppedError extends Error {
  constructor() {
    super("the harness is shutting down");
    this.name = "StoppedError";
  }
}

export interface OrderPipelineOptions {
  store: OrderStore;
  records: Records;
  connectWorld: ConnectWorld;
  /** The harness commit the stages run from, recorded in the ledger. */
  commit: string;
  stagesFor(order: Order): Stage[];
  log: (line: string) => void;
}

export type SubmitAnswer = {
  accepted: boolean;
  product_id: string;
  message: string;
};

/** `order_status`'s answer. `release` is the live version's name (`"1.0.0"`), never the release record. */
export type StatusAnswer = {
  order_id: string;
  state: OrderState;
  stage?: string;
  note: string;
  release?: string;
};

/**
 * Orders: `submit_order` records the order and returns at once; a background run moves it
 * through its stages, updating `order_status` and appending one ledger line per stage run.
 */
export class OrderPipeline {
  readonly #options: OrderPipelineOptions;
  readonly #running = new Map<string, Promise<void>>();
  #stopping = false;

  constructor(options: OrderPipelineOptions) {
    this.#options = options;
  }

  submit(input: SubmitOrderInput): SubmitAnswer {
    const productId = input.product_id ?? newProductId(input.client_name, input.run_id, input.order_id);
    const isNew = this.#options.store.insertIfNew(input, productId);
    const order = this.#options.store.getInRun(input.run_id, input.order_id);
    if (!order) throw new Error(`order ${input.order_id} was not recorded`);
    if (isNew) {
      this.#options.log(`order ${order.orderId}: accepted (${order.kind}, product ${order.productId})`);
      this.#start(order);
    } else {
      this.#options.log(`order ${order.orderId}: repeat, answered as the first time`);
    }
    // A repeat gets exactly the first answer (Check contract's idempotent rule); order_status says how it stands.
    return { accepted: true, product_id: order.productId, message: "Order accepted; work runs in the background." };
  }

  status(orderId: string): StatusAnswer | undefined {
    const order = this.#options.store.get(orderId);
    if (!order) return undefined;
    const answer: StatusAnswer = { order_id: order.orderId, state: order.state, note: order.note };
    if (order.stage !== null) answer.stage = order.stage;
    const version = releaseVersion(order.release);
    if (version !== undefined) answer.release = version;
    return answer;
  }

  /** Pick up orders a stop or crash left unfinished. */
  resumeUnfinished(): void {
    for (const order of this.#options.store.unfinished()) {
      this.#options.log(`order ${order.orderId}: resuming after a restart`);
      this.#start(order);
    }
  }

  /** Stop taking new work and wait for running stages to reach a safe point. */
  async close(): Promise<void> {
    this.#stopping = true;
    await Promise.allSettled([...this.#running.values()]);
  }

  #start(order: Order): void {
    const key = `${order.runId}\n${order.orderId}`;
    if (this.#running.has(key) || this.#stopping) return;
    const run = this.#run(order).finally(() => this.#running.delete(key));
    this.#running.set(key, run);
  }

  async #run(order: Order): Promise<void> {
    // Let submit_order answer before any work starts.
    await new Promise((resolve) => setImmediate(resolve));
    const { store, log } = this.#options;
    if (!order.world.mcp_url.startsWith("https://")) {
      // Check contract sends a synthetic world: answer the order plainly, and never call it.
      log(`order ${order.orderId}: no reachable world (mcp_url is not https); not started`);
      store.update(order, { state: "failed", stage: null, note: NO_WORLD_NOTE });
      return;
    }
    let world: WorldClient | undefined;
    try {
      world = await this.#options.connectWorld({ url: order.world.mcp_url, token: order.world.factory_token });
      await this.#recordFactoryTools(order, world);
      let last: StageResult | undefined;
      for (const stage of this.#options.stagesFor(order)) {
        last = await this.#runStage(order, stage, world);
        if (last.outcome === "failed") {
          store.update(order, { state: "failed", stage: stage.name, note: last.note });
          return;
        }
      }
      if (last?.release !== undefined) {
        store.update(order, { state: "live", stage: null, note: last.note, release: last.release });
      } else {
        store.update(order, {
          state: "failed",
          stage: null,
          note: `${last ? `${last.note} ` : ""}The harness has no stage yet that builds and releases this kind of order.`,
        });
      }
    } catch (err) {
      if (err instanceof StoppedError) {
        log(`order ${order.orderId}: stopped mid-stage; it resumes on the next start`);
        return;
      }
      const message = errorMessage(err);
      log(`order ${order.orderId}: failed (${message})`);
      store.update(order, { state: "failed", stage: store.getInRun(order.runId, order.orderId)?.stage ?? null, note: message });
    } finally {
      await world?.close().catch(() => {});
    }
  }

  /** Keep the run's factory tool list (names and schemas only). A failure here is left to the stages to meet. */
  async #recordFactoryTools(order: Order, world: WorldClient): Promise<void> {
    try {
      this.#options.records.writeWorld(order.runId, "tools-factory", await world.listTools());
    } catch (err) {
      this.#options.log(`order ${order.orderId}: could not record the world's tools (${errorMessage(err)})`);
    }
  }

  async #runStage(order: Order, stage: Stage, world: WorldClient): Promise<StageResult> {
    this.#options.store.update(order, { state: stage.state, stage: stage.name, note: `${stage.name} running` });
    const startedAt = new Date();
    let result: StageResult;
    try {
      result = await stage.run({ order, world, connectWorld: this.#options.connectWorld, records: this.#options.records, stopping: () => this.#stopping });
    } catch (err) {
      if (err instanceof StoppedError) throw err;
      result = { outcome: "failed", note: `${stage.name} failed: ${errorMessage(err)}` };
    }
    const finishedAt = new Date();
    this.#options.records.appendLedger(order.productId, {
      product_id: order.productId,
      order_id: order.orderId,
      run_id: order.runId,
      stage: stage.name,
      harness: result.harness ?? "delivery-harness",
      model: result.model ?? "none",
      route: result.route ?? null,
      tokens: (result.tokensIn ?? 0) + (result.tokensOut ?? 0) || (result.tokens ?? 0),
      tokens_in: result.tokensIn ?? null,
      tokens_out: result.tokensOut ?? null,
      cost_usd: result.costUsd ?? 0,
      cost_kind: result.costKind ?? null,
      started_at: startedAt.toISOString(),
      finished_at: finishedAt.toISOString(),
      duration_ms: finishedAt.getTime() - startedAt.getTime(),
      outcome: result.outcome,
      harness_commit: this.#options.commit,
      note: result.note,
    });
    return result;
  }
}

export const NO_WORLD_NOTE =
  "No reachable world: world.mcp_url is not an https address (a contract-check order), so no stage was run and the world was not called.";

/** A readable product id, the same for the same order every time. */
/** A product per run: Sim Hours reuses `order_id` across runs of a scenario (ADR 0007). */
export function newProductId(clientName: string, runId: string, orderId: string): string {
  const slug = clientName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const hash = createHash("sha256").update(`${runId}\n${orderId}`).digest("hex").slice(0, 8);
  return `${slug || "product"}-${hash}`;
}

/** The version a stored release record names. */
function releaseVersion(release: unknown): string | undefined {
  if (release && typeof release === "object" && "version" in release && typeof release.version === "string") return release.version;
  return undefined;
}
