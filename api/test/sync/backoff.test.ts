import { describe, expect, it } from 'vitest';
import { computeBackoffMs } from '../../src/sync/backoff.js';

describe('computeBackoffMs (equal jitter)', () => {
  it('never drops below half the exponential step', () => {
    expect(computeBackoffMs(1, () => 0)).toBe(2500);
    expect(computeBackoffMs(3, () => 0)).toBe(10_000);
  });
  it('stays under the full step', () => {
    const hi = () => 0.999999;
    expect(computeBackoffMs(1, hi)).toBeLessThan(5000);
    expect(computeBackoffMs(3, hi)).toBeLessThan(20_000);
  });
  it('is capped at 15 minutes', () => {
    expect(computeBackoffMs(30, () => 0.999999)).toBeLessThanOrEqual(900_000);
    expect(computeBackoffMs(30, () => 0)).toBe(450_000);
  });
  it('rides out at least a 30-minute outage with the default 12 attempts even with minimum jitter', () => {
    const total = Array.from({ length: 11 }, (_, i) => computeBackoffMs(i + 1, () => 0)).reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(30 * 60 * 1000);
  });
});
