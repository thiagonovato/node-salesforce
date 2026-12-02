import { describe, expect, it } from 'vitest';
import { leadPayloadSchema } from '../../src/leads/schema.js';
import { validLead } from '../fixtures/lead.js';

const ok = (l: unknown) => leadPayloadSchema.safeParse(l).success;

describe('leadPayloadSchema hardening', () => {
  it.each(['firstName', 'lastName', 'phone', 'postalCode', 'campaign', 'adId', 'externalLeadId'])(
    'rejects a NUL byte in %s',
    (field) => {
      expect(ok({ ...validLead(), [field]: 'a\u0000b' })).toBe(false);
    },
  );
  it.each(['text', 'userAgent'])('rejects a NUL byte in consent.%s', (field) => {
    const l = validLead();
    l.consent = { ...l.consent, [field]: 'a\u0000b' };
    expect(ok(l)).toBe(false);
  });
  it.each(['0000-01-01T00:00:00Z', '1900-01-01T00:00:00Z', '9999-12-31T23:59:59Z'])(
    'rejects an out-of-range consent timestamp %s',
    (timestamp) => {
      const l = validLead();
      l.consent = { ...l.consent, timestamp };
      expect(ok(l)).toBe(false);
    },
  );
  it('respects Salesforce field sizes', () => {
    expect(ok({ ...validLead(), externalLeadId: 'x'.repeat(87) })).toBe(true);
    expect(ok({ ...validLead(), externalLeadId: 'x'.repeat(88) })).toBe(false);
    expect(ok({ ...validLead(), firstName: 'x'.repeat(40) })).toBe(true);
    expect(ok({ ...validLead(), firstName: 'x'.repeat(41) })).toBe(false);
    expect(ok({ ...validLead(), postalCode: 'x'.repeat(20) })).toBe(true);
    expect(ok({ ...validLead(), postalCode: 'x'.repeat(21) })).toBe(false);
  });
});
