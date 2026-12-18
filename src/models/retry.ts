/** Waits before each retry of a temporary failure; jitter spreads out clients that failed together. */
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 1500];

/** A delay between half and one and a half times `ms`. */
export function withJitter(ms: number, random: () => number = Math.random): number {
  return Math.round(ms * (0.5 + random()));
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
