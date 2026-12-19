/** Waits before each retry of a temporary failure; jitter spreads out clients that failed together. */
// About 40 s in all: long enough to ride out a lost DNS lookup or a dropped connection on a flaky network (contract-check
// attempt 13: both model routes failed on EAI_AGAIN within 2 s, and the examiner wrote nothing).
export const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 9_000, 27_000];

/** A delay between half and one and a half times `ms`. */
export function withJitter(ms: number, random: () => number = Math.random): number {
  return Math.round(ms * (0.5 + random()));
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
