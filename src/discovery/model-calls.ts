import type { ChatRequest, ChatResult, CostKind } from "../models/types.js";

/** What discovery needs of the model router: one chat call on a named stage. */
export interface DiscoveryModels {
  chat(stage: string, request: ChatRequest): Promise<ChatResult & { stage: string }>;
}

export const DISCOVERY_STAGE = "discovery";

/** Tokens, cost and routes a stage spent over its model calls: one ledger line's figures. */
export class Usage {
  calls = 0;
  tokensIn = 0;
  tokensOut = 0;
  costUsd = 0;
  readonly models = new Set<string>();
  readonly harnesses = new Set<string>();
  readonly costKinds = new Set<CostKind>();

  add(r: ChatResult): void {
    this.calls += 1;
    this.tokensIn += r.tokensIn;
    this.tokensOut += r.tokensOut;
    this.costUsd += r.costUsd;
    this.models.add(r.model);
    this.harnesses.add(r.harness);
    this.costKinds.add(r.costKind);
  }

  get tokens(): number {
    return this.tokensIn + this.tokensOut;
  }

  /** The call's own figures, as a conversation line carries them. */
  static of(r: ChatResult): { route: string; tokens_in: number; tokens_out: number; cost_usd: number } {
    return { route: r.route, tokens_in: r.tokensIn, tokens_out: r.tokensOut, cost_usd: r.costUsd };
  }
}
