import { describe, expect, it } from 'vitest';
import { computeBackoffMs } from '../../src/sync/backoff.js';

describe('computeBackoffMs', () => {
  it('grows exponentially under the cap', () => {
    const hi = () => 0.999999;
    expect(computeBackoffMs(1, hi)).toBeLessThan(1000);
    expect(computeBackoffMs(3, hi)).toBeLessThan(4000);
    expect(computeBackoffMs(20, hi)).toBeLessThanOrEqual(300000);
  });
  it('is 0 with random 0', () => expect(computeBackoffMs(5, () => 0)).toBe(0));
});
