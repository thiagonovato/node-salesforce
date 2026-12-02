import { describe, expect, it, vi } from 'vitest';
import { evaluateTcpa } from '../../src/leads/tcpaGate.js';
import { validLead } from '../fixtures/lead.js';

const notDnc = async () => false;

describe('evaluateTcpa', () => {
  it('accepts a valid lead', async () => {
    expect(await evaluateTcpa(validLead(), notDnc)).toEqual({ accepted: true, phoneE164: '+19415551234' });
  });
  it('rejects missing consent', async () => {
    const { consent: _c, ...rest } = validLead();
    expect(await evaluateTcpa(rest, notDnc)).toMatchObject({ accepted: false, reason: 'CONSENT_MISSING' });
  });
  it('rejects given:false', async () => {
    const l = validLead();
    l.consent = { ...l.consent, given: false };
    expect(await evaluateTcpa(l, notDnc)).toMatchObject({ accepted: false, reason: 'CONSENT_MISSING' });
  });
  it('rejects incomplete consent (missing ip)', async () => {
    const l = validLead();
    delete l.consent!.ip;
    expect(await evaluateTcpa(l, notDnc)).toMatchObject({ accepted: false, reason: 'CONSENT_INCOMPLETE' });
  });
  it('rejects non-US phone', async () => {
    const l = { ...validLead(), phone: '+442079460958' };
    expect(await evaluateTcpa(l, notDnc)).toEqual({ accepted: false, reason: 'INVALID_PHONE', phoneE164: null });
  });
  it('rejects DNC numbers', async () => {
    expect(await evaluateTcpa(validLead(), async () => true)).toEqual({
      accepted: false,
      reason: 'ON_DNC',
      phoneE164: '+19415551234',
    });
  });
  it('first failure wins: no consent and bad phone → CONSENT_MISSING', async () => {
    const { consent: _c, ...rest } = validLead();
    expect(await evaluateTcpa({ ...rest, phone: 'abc' }, notDnc)).toMatchObject({ reason: 'CONSENT_MISSING' });
  });
  it('does not query DNC when phone is invalid', async () => {
    const isOnDnc = vi.fn(async () => false);
    await evaluateTcpa({ ...validLead(), phone: 'abc' }, isOnDnc);
    expect(isOnDnc).not.toHaveBeenCalled();
  });
});
