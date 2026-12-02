import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nock from 'nock';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSalesforceClient, type SalesforceClient } from '../../src/salesforce/client.js';
import { SalesforceError } from '../../src/salesforce/gateway.js';

const LOGIN = 'https://login.sf-test.example';
const INSTANCE = 'https://org.sf-test.example';
const API = '/services/data/v68.0';

let client: SalesforceClient;
beforeAll(() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sf-key-'));
  const keyFile = path.join(dir, 'test.key');
  writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  client = createSalesforceClient({
    loginUrl: LOGIN,
    clientId: 'client-id-1',
    username: 'integration@sf-test.example',
    privateKeyPath: keyFile,
  });
});
beforeEach(() => {
  nock.disableNetConnect();
  // A fresh client per test would re-auth; one cached session is enough, extra tokens are allowed.
  nock(LOGIN)
    .post('/services/oauth2/token')
    .optionally()
    .times(3)
    .reply(200, { access_token: 'tok', instance_url: INSTANCE });
});
afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

const record = (over: Record<string, unknown> = {}) => ({
  attributes: { type: 'Lead' },
  Id: '00Q000000000001AAA',
  OwnerId: '005000000000001AAA',
  External_Id__c: 'facebook:fb-1',
  Do_Not_Call__c: false,
  ...over,
});
const queryReply = (records: unknown[]) => ({ totalSize: records.length, done: true, records });

async function capturedQuery(records: unknown[], run: () => Promise<unknown>): Promise<string> {
  let q = '';
  nock(INSTANCE)
    .get(`${API}/query`)
    .query((qs) => {
      q = String(qs.q);
      return true;
    })
    .reply(200, queryReply(records));
  await run();
  return q;
}

describe('findLead', () => {
  const ask = { externalId: 'facebook:fb-1', phone: '+19415551234', email: 'jane@example.test' };

  it('queries by external id, phone and email, excluding converted leads for the contact match', async () => {
    const q = await capturedQuery([], () => client.findLead(ask));
    expect(q).toContain("FROM Lead WHERE External_Id__c = 'facebook:fb-1'");
    expect(q).toContain("IsConverted = false AND (Phone = '+19415551234' OR Email = 'jane@example.test')");
    expect(q).toContain('ORDER BY CreatedDate ASC LIMIT 5');
  });

  it('omits the email clause when the lead has no email', async () => {
    const q = await capturedQuery([], () => client.findLead({ ...ask, email: null }));
    expect(q).not.toContain('Email =');
    expect(q).toContain("Phone = '+19415551234'");
  });

  it('escapes backslashes and quotes so the query stays valid and matches nothing extra', async () => {
    const q = await capturedQuery([], () =>
      client.findLead({ externalId: "x' OR Id != '", phone: '+1\\5', email: "o'brien@x.test" }),
    );
    expect(q).toContain("External_Id__c = 'x\\' OR Id != \\''");
    expect(q).toContain("Phone = '+1\\\\5'");
    expect(q).toContain("Email = 'o\\'brien@x.test'");
  });

  it('prefers the record with the same external id over an older contact match', async () => {
    nock(INSTANCE)
      .get(`${API}/query`)
      .query(true)
      .reply(
        200,
        queryReply([
          record({ Id: '00Q000000000009AAA', External_Id__c: 'google:g-9' }),
          record({ Id: '00Q000000000001AAA', External_Id__c: 'facebook:fb-1' }),
        ]),
      );
    expect(await client.findLead(ask)).toEqual({
      id: '00Q000000000001AAA',
      ownerId: '005000000000001AAA',
      externalId: 'facebook:fb-1',
      doNotCall: false,
    });
  });

  it('returns the oldest record when none has the same external id, and null when nothing matches', async () => {
    nock(INSTANCE)
      .get(`${API}/query`)
      .query(true)
      .reply(200, queryReply([record({ External_Id__c: 'google:g-9', Do_Not_Call__c: true })]));
    expect(await client.findLead(ask)).toMatchObject({ externalId: 'google:g-9', doNotCall: true });
    nock(INSTANCE).get(`${API}/query`).query(true).reply(200, queryReply([]));
    expect(await client.findLead(ask)).toBeNull();
  });
});

describe('createLead and updateLead', () => {
  it('createLead POSTs the fields and returns the new Id', async () => {
    let body: unknown;
    nock(INSTANCE)
      .post(`${API}/sobjects/Lead`, (b) => {
        body = b;
        return true;
      })
      .reply(201, { id: '00Q000000000002AAA', success: true, errors: [] });
    expect(await client.createLead({ LastName: 'Doe', Company: 'Unknown' })).toBe('00Q000000000002AAA');
    expect(body).toEqual({ LastName: 'Doe', Company: 'Unknown' });
  });

  it('createLead sends the duplicate-rule header so the org fuzzy rule cannot reject a lead (ADR 0006)', async () => {
    let header: unknown;
    nock(INSTANCE)
      .post(`${API}/sobjects/Lead`)
      .reply(function () {
        header = this.req.headers['sforce-duplicate-rule-header'];
        return [201, { id: '00Q000000000004AAA', success: true, errors: [] }];
      });
    await client.createLead({ LastName: 'Doe', Company: 'Unknown' });
    expect(header).toBe('allowSave=true');
  });

  it('updateLead PATCHes only the given fields on the given Id', async () => {
    let body: unknown;
    nock(INSTANCE)
      .patch(`${API}/sobjects/Lead/00Q000000000002AAA`, (b) => {
        body = b;
        return true;
      })
      .reply(204);
    await client.updateLead('00Q000000000002AAA', { Campaign_Detail__c: 'c2' });
    expect(body).toEqual({ Campaign_Detail__c: 'c2' });
  });

  it('re-authenticates once on INVALID_SESSION_ID and then succeeds', async () => {
    nock(INSTANCE)
      .post(`${API}/sobjects/Lead`)
      .reply(401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired' }]);
    nock(INSTANCE).post(`${API}/sobjects/Lead`).reply(201, { id: '00Q000000000003AAA', success: true, errors: [] });
    expect(await client.createLead({ LastName: 'Doe' })).toBe('00Q000000000003AAA');
  });
});

describe('error mapping', () => {
  const fail = async (status: number, body: unknown) => {
    nock(INSTANCE).post(`${API}/sobjects/Lead`).reply(status, body as nock.Body);
    return client.createLead({ LastName: 'Doe' }).catch((e: unknown) => e as SalesforceError);
  };

  it.each([
    [403, 'REQUEST_LIMIT_EXCEEDED', true],
    [400, 'UNABLE_TO_LOCK_ROW', true],
    [400, 'DUPLICATE_VALUE', true],
    [400, 'REQUIRED_FIELD_MISSING', false],
    [400, 'FIELD_CUSTOM_VALIDATION_EXCEPTION', false],
  ])('%i %s => retryable %s, message carries only the code', async (status, code, retryable) => {
    const err = await fail(status, [{ errorCode: code, message: 'value secret@x.test +19415551234 is bad' }]);
    expect(err).toBeInstanceOf(SalesforceError);
    expect(err.retryable).toBe(retryable);
    expect(err.message).toBe(`salesforce request failed: ${code}`);
  });

  it('treats a 5xx without a Salesforce error body as retryable', async () => {
    const err = await fail(503, 'Service Unavailable');
    expect(err).toBeInstanceOf(SalesforceError);
    expect(err.retryable).toBe(true);
  });
});
