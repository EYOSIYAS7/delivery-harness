/**
 * Spend per account against its cap. The subscription's cap is in API-equivalent dollars, calibrated
 * against Claude Code's `/usage` so it stands for 25% of the developer's weekly limit (ADR 0010).
 * An account with no cap is unlimited; a retired one (spent key, usage limit) is refused for the run.
 */
export class RouteBudget {
  readonly #caps: Readonly<Record<string, number>>;
  readonly #spent = new Map<string, number>();
  readonly #retired = new Map<string, string>();

  constructor(caps: Readonly<Record<string, number>>, spentSoFar: Readonly<Record<string, number>> = {}) {
    this.#caps = caps;
    for (const [account, usd] of Object.entries(spentSoFar)) this.#spent.set(account, usd);
  }

  check(account: string): { ok: true; remainingUsd: number } | { ok: false; reason: string } {
    const retired = this.#retired.get(account);
    if (retired !== undefined) return { ok: false, reason: `retired: ${retired}` };
    const cap = this.#caps[account];
    if (cap === undefined) return { ok: true, remainingUsd: Infinity };
    const remainingUsd = cap - this.spent(account);
    if (remainingUsd <= 0) return { ok: false, reason: `cap of $${cap} reached ($${this.spent(account).toFixed(4)} spent)` };
    return { ok: true, remainingUsd };
  }

  record(account: string, usd: number): void {
    this.#spent.set(account, this.spent(account) + usd);
  }

  retire(account: string, reason: string): void {
    this.#retired.set(account, reason);
  }

  spent(account: string): number {
    return this.#spent.get(account) ?? 0;
  }
}

/** What each account spent according to ledger lines started at or after `since` (all lines without it). */
export function spendFromLedger(
  lines: Iterable<{ account?: string; cost_usd?: number; started_at?: string }>,
  since?: string,
): Record<string, number> {
  const from = since ? Date.parse(since) : -Infinity;
  const spent: Record<string, number> = {};
  for (const line of lines) {
    if (!line.account || typeof line.cost_usd !== "number") continue;
    if (line.started_at && Date.parse(line.started_at) < from) continue;
    spent[line.account] = (spent[line.account] ?? 0) + line.cost_usd;
  }
  return spent;
}
