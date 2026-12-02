import { describe, expect, it } from 'vitest';
import { leadPayloadSchema, toSalesforceExternalId } from '../../src/leads/schema.js';
import { validLead } from '../fixtures/lead.js';

describe('leadPayloadSchema', () => {
  it('parses the valid fixture', () => {
    expect(leadPayloadSchema.safeParse(validLead()).success).toBe(true);
  });
  it('parses a lead without consent', () => {
    const { consent: _c, ...rest } = validLead();
    expect(leadPayloadSchema.safeParse(rest).success).toBe(true);
  });
  it('rejects a bad consent timestamp', () => {
    const l = validLead();
    l.consent = { ...l.consent, timestamp: 'yesterday' };
    expect(leadPayloadSchema.safeParse(l).success).toBe(false);
  });
  it('rejects unknown source', () => {
    expect(leadPayloadSchema.safeParse({ ...validLead(), source: 'tiktok' }).success).toBe(false);
  });
  it('rejects invalid email', () => {
    expect(leadPayloadSchema.safeParse({ ...validLead(), email: 'nope' }).success).toBe(false);
  });
  it('strips unknown keys', () => {
    const r = leadPayloadSchema.parse({ ...validLead(), ssn: '123' });
    expect('ssn' in r).toBe(false);
  });
});

describe('toSalesforceExternalId', () => {
  it('joins source and id', () => {
    expect(toSalesforceExternalId('facebook', 'fb-123456')).toBe('facebook:fb-123456');
  });
});
