const BASE_MS = 5000;
const CAP_MS = 900_000;

/**
 * Exponential backoff with equal jitter: half the step is fixed, half is random, so a retry is
 * never immediate and a Salesforce outage of an hour or so is ridden out. `attempt` starts at 1.
 */
export function computeBackoffMs(attempt: number, random: () => number = Math.random): number {
  const step = Math.min(CAP_MS, BASE_MS * 2 ** (attempt - 1));
  return Math.floor(step / 2 + random() * (step / 2));
}
