import { errorMessage } from "../errors.js";
import type { RouteBudget } from "./budget.js";
import { RouteExhaustedError, type AgentRequest, type AgentResult, type AgentRoute, type ChatRequest, type ChatResult, type ChatRoute } from "./types.js";

/** A route passed over on the way to the one that answered, and why: the ledger's routing note. */
export interface Skipped {
  route: string;
  reason: string;
}

export interface ModelRouterOptions {
  /** Each stage's chat routes, first choice first. */
  chat: Readonly<Record<string, readonly ChatRoute[]>>;
  /** Each stage's coding-agent routes, first choice first. */
  agent: Readonly<Record<string, readonly AgentRoute[]>>;
  budget: RouteBudget;
  log?: (line: string) => void;
}

/** Below this, a coding-agent session is not started on an account: it could not get anything done. */
const MIN_AGENT_BUDGET_USD = 0.05;

/**
 * Runs each stage's calls on its chain of routes: an account at its cap is skipped, a failing route
 * hands over to the next, a spent account is retired for the run, and every answer's cost is booked.
 */
export class ModelRouter {
  readonly #options: ModelRouterOptions;

  constructor(options: ModelRouterOptions) {
    this.#options = options;
  }

  get budget(): RouteBudget {
    return this.#options.budget;
  }

  /**
   * A stage's chat call. `accept`, when given, checks each reply (it throws to refuse one, e.g. JSON that does not
   * parse): a refused reply is booked and the next route is tried. The refused replies come back in `rejected` so the
   * caller's ledger line counts their tokens and cost too.
   */
  async chat(stage: string, request: ChatRequest, accept?: (reply: ChatResult) => void): Promise<ChatResult & { stage: string; skipped: Skipped[]; rejected: ChatResult[] }> {
    const rejected: ChatResult[] = [];
    const result = await this.#tryChain(stage, this.#options.chat[stage], (route) => route.chat(request), () => true, (reply) => {
      if (!accept) return;
      try {
        accept(reply);
      } catch (err) {
        rejected.push(reply);
        throw new Error(`reply refused: ${errorMessage(err)}`);
      }
    });
    return { ...result, rejected };
  }

  agent(stage: string, request: AgentRequest): Promise<AgentResult & { stage: string; skipped: Skipped[] }> {
    return this.#tryChain(
      stage,
      this.#options.agent[stage],
      (route, remainingUsd) => route.run({ ...request, maxBudgetUsd: Math.min(request.maxBudgetUsd, remainingUsd) }),
      (remainingUsd) => remainingUsd >= MIN_AGENT_BUDGET_USD,
    );
  }

  async #tryChain<R extends ChatRoute | AgentRoute, T extends ChatResult | AgentResult>(
    stage: string,
    routes: readonly R[] | undefined,
    call: (route: R, remainingUsd: number) => Promise<T>,
    enough: (remainingUsd: number) => boolean,
    accept: (result: T) => void = () => {},
  ): Promise<T & { stage: string; skipped: Skipped[] }> {
    if (!routes?.length) throw new Error(`no routes for stage ${stage}`);
    const { budget, log } = this.#options;
    const skipped: Skipped[] = [];
    for (const route of routes) {
      const allowed = budget.check(route.account);
      if (!allowed.ok || !enough(allowed.remainingUsd)) {
        skipped.push({ route: route.name, reason: allowed.ok ? `only $${allowed.remainingUsd.toFixed(4)} left on ${route.account}` : allowed.reason });
        continue;
      }
      try {
        const result = await call(route, allowed.remainingUsd);
        budget.record(route.account, result.costUsd);
        accept(result);
        return { ...result, stage, skipped };
      } catch (err) {
        if (err instanceof RouteExhaustedError) budget.retire(route.account, errorMessage(err));
        skipped.push({ route: route.name, reason: errorMessage(err) });
        log?.(`stage ${stage}: route ${route.name} failed (${errorMessage(err)}); trying the next`);
      }
    }
    throw new Error(`no route could answer stage ${stage}: ${skipped.map((s) => `${s.route}: ${s.reason}`).join("; ")}`);
  }
}
