import { describe, expect, it, vi } from 'vitest';
import type { SalesforceLeadRecord } from '../../src/salesforce/client.js';
import { SalesforceError, toSalesforceLeadInput } from '../../src/salesforce/gateway.js';
import { LiveSalesforceGateway } from '../../src/salesforce/liveGateway.js';
import type { ClaimedLead } from '../../src/leads/repository.js';
import { validLead } from '../fixtures/lead.js';

function claimed(): ClaimedLead {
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
  };
}
const input = () => toSalesforceLeadInput(claimed());
const EXT = 'facebook:fb-123456';
const found = (over: Partial<SalesforceLeadRecord> = {}): SalesforceLeadRecord => ({
  id: '00Q000000000001AAA',
  ownerId: '005REP1',
  externalId: EXT,
  doNotCall: false,
  ...over,
});

function setup(existing: SalesforceLeadRecord | null, owner: string | null = '005REP2') {
  const client = {
    findLead: vi.fn(async () => existing),
    createLead: vi.fn(async () => '00Q000000000009AAA'),
    updateLead: vi.fn(async () => undefined),
  };
  const pickOwner = vi.fn(async () => owner);
  const log = { info: vi.fn() };
  return { client, pickOwner, log, gateway: new LiveSalesforceGateway(client, pickOwner, log) };
}

const CONSENT_FIELDS = [
  'Campaign_Detail__c',
  'Consent_Proof_Url__c',
  'Consent_Text__c',
  'Consent_Timestamp__c',
  'TCPA_Consent__c',
];

describe('LiveSalesforceGateway.upsertLead', () => {
  it('looks the lead up by external id, phone and email', async () => {
    const { gateway, client } = setup(null);
    await gateway.upsertLead(input());
    expect(client.findLead).toHaveBeenCalledWith({ externalId: EXT, phone: '+19415551234', email: 'jane@example.com' });
  });

  it('new lead: routes, creates with consent fields and the owner, reports created', async () => {
    const { gateway, client, pickOwner } = setup(null);
    const res = await gateway.upsertLead(input());
    expect(pickOwner).toHaveBeenCalledOnce();
    expect(client.createLead).toHaveBeenCalledWith({
      External_Id__c: EXT,
      FirstName: 'Jane',
      LastName: 'Doe',
      Company: 'Unknown',
      Email: 'jane@example.com',
      Phone: '+19415551234',
      LeadSource: 'facebook',
      Campaign_Detail__c: 'fl-solar-q4',
      TCPA_Consent__c: true,
      Consent_Timestamp__c: '2026-12-01T14:03:00Z',
      Consent_Text__c: 'By clicking Submit I agree that TerraMark may call/text me.',
      Consent_Proof_Url__c: 'https://cert.trustedform.com/abc',
      OwnerId: '005REP2',
    });
    expect(res).toEqual({ salesforceId: '00Q000000000009AAA', created: true, ownerId: '005REP2' });
    expect(client.updateLead).not.toHaveBeenCalled();
  });

  it('omits null optional fields on create', async () => {
    const { gateway, client } = setup(null);
    await gateway.upsertLead({ ...input(), email: null, campaignDetail: null });
    const fields = client.createLead.mock.calls[0]![0] as Record<string, unknown>;
    for (const k of ['Email', 'Campaign_Detail__c']) expect(fields).not.toHaveProperty(k);
  });

  it('never writes the address fields: the integration user cannot access State or PostalCode', async () => {
    const { gateway, client } = setup(null);
    await gateway.upsertLead(input());
    const fields = client.createLead.mock.calls[0]![0] as Record<string, unknown>;
    for (const k of ['State', 'StateCode', 'PostalCode', 'Street', 'City', 'Country']) expect(fields).not.toHaveProperty(k);
  });

  it('no routing rule: non-retryable error, nothing is created unowned', async () => {
    const { gateway, client } = setup(null, null);
    const err = await gateway.upsertLead(input()).catch((e: unknown) => e as SalesforceError);
    expect(err).toBeInstanceOf(SalesforceError);
    expect(err.retryable).toBe(false);
    expect(err.message).toBe('no routing rule');
    expect(client.createLead).not.toHaveBeenCalled();
  });

  it('retry of the same lead (same external id): updates everything except owner, no routing, created=false', async () => {
    const { gateway, client, pickOwner } = setup(found());
    const res = await gateway.upsertLead(input());
    expect(pickOwner).not.toHaveBeenCalled();
    expect(client.createLead).not.toHaveBeenCalled();
    const [id, fields] = client.updateLead.mock.calls[0]! as [string, Record<string, unknown>];
    expect(id).toBe('00Q000000000001AAA');
    expect(fields).toMatchObject({ FirstName: 'Jane', Phone: '+19415551234', TCPA_Consent__c: true });
    expect(fields).not.toHaveProperty('OwnerId');
    expect(fields).not.toHaveProperty('Do_Not_Call__c');
    expect(res).toEqual({ salesforceId: '00Q000000000001AAA', created: false });
  });

  it('same person, different external id: links and updates only campaign and consent fields', async () => {
    const { gateway, client, pickOwner } = setup(found({ externalId: 'google:g-7' }));
    const res = await gateway.upsertLead(input());
    expect(pickOwner).not.toHaveBeenCalled();
    expect(client.createLead).not.toHaveBeenCalled();
    const [, fields] = client.updateLead.mock.calls[0]! as [string, Record<string, unknown>];
    expect(Object.keys(fields).sort()).toEqual(CONSENT_FIELDS);
    expect(res).toEqual({ salesforceId: '00Q000000000001AAA', created: false });
  });

  it.each([
    ['same external id', EXT],
    ['different external id', 'google:g-7'],
  ])('existing Lead flagged Do Not Call (%s): never written, row flagged for review', async (_n, externalId) => {
    const { gateway, client } = setup(found({ externalId, doNotCall: true }));
    const res = await gateway.upsertLead(input());
    expect(res.needsReview).toBe(true);
    for (const [, fields] of client.updateLead.mock.calls as [string, Record<string, unknown>][]) {
      expect(fields).not.toHaveProperty('Do_Not_Call__c');
    }
  });

  it('a DUPLICATE_VALUE from create propagates unchanged so the worker retries and finds the Lead', async () => {
    const { gateway, client } = setup(null);
    client.createLead.mockRejectedValueOnce(new SalesforceError('salesforce request failed: DUPLICATE_VALUE', true));
    const err = await gateway.upsertLead(input()).catch((e: unknown) => e as SalesforceError);
    expect(err.retryable).toBe(true);
  });

  it('logs only the Salesforce Id and the case, never lead data', async () => {
    const { gateway, log } = setup(null);
    await gateway.upsertLead(input());
    const logged = JSON.stringify(log.info.mock.calls);
    expect(logged).toContain('00Q000000000009AAA');
    for (const pii of ['jane@example.com', '9415551234', 'Jane', 'Doe', 'By clicking']) {
      expect(logged).not.toContain(pii);
    }
  });
});
