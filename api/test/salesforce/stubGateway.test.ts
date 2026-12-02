import { describe, expect, it, vi } from 'vitest';
import { SalesforceError, toSalesforceLeadInput } from '../../src/salesforce/gateway.js';
import { StubSalesforceGateway } from '../../src/salesforce/stubGateway.js';
import type { ClaimedLead } from '../../src/leads/repository.js';
import { validLead } from '../fixtures/lead.js';

function claimed(over: Partial<ClaimedLead> = {}): ClaimedLead {
  const l = validLead();
  return {
    id: 'id-1',
    source: l.source,
    externalLeadId: l.externalLeadId,
    firstName: l.firstName,
    lastName: l.lastName,
    email: l.email ?? null,
    phoneE164: '+19415551234',
    state: l.state ?? null,
    postalCode: l.postalCode ?? null,
    campaign: l.campaign ?? null,
    adId: l.adId ?? null,
    attempts: 1,
    consent: l.consent,
    ...over,
  };
}

describe('StubSalesforceGateway', () => {
  it('returns a deterministic 18-char id starting 00Q and logs only externalId', async () => {
    const info = vi.fn();
    const gw = new StubSalesforceGateway({ info });
    const input = toSalesforceLeadInput(claimed());
    const a = await gw.upsertLead(input);
    const b = await gw.upsertLead(input);
    expect(a.salesforceId).toHaveLength(18);
    expect(a.salesforceId.startsWith('00Q')).toBe(true);
    expect(b.salesforceId).toBe(a.salesforceId);
    expect(info).toHaveBeenCalledWith({ externalId: 'facebook:fb-123456' }, 'salesforce.stub.upsertLead');
  });
});

describe('toSalesforceLeadInput', () => {
  it('maps a claimed lead', () => {
    const i = toSalesforceLeadInput(claimed());
    expect(i).toMatchObject({
      externalId: 'facebook:fb-123456',
      phone: '+19415551234',
      leadSource: 'facebook',
      campaignDetail: 'fl-solar-q4',
      tcpaConsent: true,
      consentProofUrl: 'https://cert.trustedform.com/abc',
    });
  });
  it('falls back to pageUrl when no certificate', () => {
    const l = validLead();
    const i = toSalesforceLeadInput(claimed({ consent: { ...l.consent, certificateUrl: undefined } }));
    expect(i.consentProofUrl).toBe('https://example.com/solar');
  });
  it('throws a non-retryable error when consent proof is missing', () => {
    try {
      toSalesforceLeadInput(claimed({ consent: undefined }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SalesforceError);
      expect((e as SalesforceError).retryable).toBe(false);
    }
  });
});
