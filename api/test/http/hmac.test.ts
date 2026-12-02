import { describe, expect, it } from 'vitest';
import { sign, verifySignature } from '../../src/http/hmac.js';

const body = Buffer.from('{"a":1}');

describe('hmac', () => {
  it('accepts a valid signature', () => expect(verifySignature(body, sign(body, 's1'), ['s1'])).toBe(true));
  it('accepts during rotation', () =>
    expect(verifySignature(body, sign(body, 's1'), ['old', 's1'])).toBe(true));
  it('rejects wrong secret', () => expect(verifySignature(body, sign(body, 'x'), ['s1'])).toBe(false));
  it('rejects missing header', () => expect(verifySignature(body, undefined, ['s1'])).toBe(false));
  it('rejects header without prefix', () =>
    expect(verifySignature(body, sign(body, 's1').replace('sha256=', ''), ['s1'])).toBe(false));
  it('rejects different length without throwing', () =>
    expect(verifySignature(body, 'sha256=abcd', ['s1'])).toBe(false));
  it('rejects when no secrets configured', () =>
    expect(verifySignature(body, sign(body, 's1'), [])).toBe(false));
});
