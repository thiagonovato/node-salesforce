const BASE_MS = 1000;
const CAP_MS = 300_000;

/** Exponential backoff with full jitter. `attempt` starts at 1. */
export function computeBackoffMs(attempt: number, random: () => number = Math.random): number {
  return Math.floor(random() * Math.min(CAP_MS, BASE_MS * 2 ** (attempt - 1)));
}
