import { describe, expect, it } from 'vitest';
import { normalizeUsPhone } from '../../src/leads/phone.js';

describe('normalizeUsPhone', () => {
  it.each([
    ['(941) 555-1234', '+19415551234'],
    ['+1 941 555 1234', '+19415551234'],
  ])('normalizes %s', (raw, e164) => expect(normalizeUsPhone(raw)).toBe(e164));

  it.each(['+44 20 7946 0958', '555-1234', 'abc'])('rejects %s', (raw) =>
    expect(normalizeUsPhone(raw)).toBeNull(),
  );
});
