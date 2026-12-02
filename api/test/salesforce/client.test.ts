import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import nock from 'nock';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSalesforceClient } from '../../src/salesforce/client.js';
import { SalesforceError } from '../../src/salesforce/gateway.js';

const LOGIN = 'https://login.sf-test.example';
const INSTANCE = 'https://org.sf-test.example';
// Any REST call returns the Sforce-Limit-Info header; /limits itself is blocked for the integration license.
const USAGE_PATH = '/services/data/v68.0/';
const usageHeaders = { 'Sforce-Limit-Info': 'api-usage=679/15000' };

let publicKey: string;
let cfg: { loginUrl: string; clientId: string; username: string; privateKeyPath: string };

beforeAll(() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sf-key-'));
  const keyFile = path.join(dir, 'test.key');
  writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  cfg = { loginUrl: LOGIN, clientId: 'client-id-1', username: 'integration@sf-test.example', privateKeyPath: keyFile };
});

beforeEach(() => nock.disableNetConnect());
afterEach(() => {
  nock.cleanAll();
  nock.enableNetConnect();
});

const tokenReply = (token: string) => ({ access_token: token, instance_url: INSTANCE });

describe('createSalesforceClient', () => {
  it('signs a JWT assertion, exchanges it, and reads remaining calls from the Sforce-Limit-Info header', async () => {
    let body = '';
    nock(LOGIN)
      .post('/services/oauth2/token', (b) => {
        body = typeof b === 'string' ? b : new URLSearchParams(b as Record<string, string>).toString();
        return true;
      })
      .reply(200, tokenReply('tok-1'));
    nock(INSTANCE, { reqheaders: { authorization: 'Bearer tok-1' } }).get(USAGE_PATH).reply(200, {}, usageHeaders);

    const out = await createSalesforceClient(cfg).getApiUsage();

    expect(out).toEqual({ dailyApiRequestsRemaining: 14321 });
    const form = new URLSearchParams(body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const claims = jwt.verify(form.get('assertion') ?? '', publicKey, { algorithms: ['RS256'] }) as jwt.JwtPayload;
    expect(claims.iss).toBe('client-id-1');
    expect(claims.sub).toBe('integration@sf-test.example');
    expect(claims.aud).toBe(LOGIN);
    expect((claims.exp ?? 0) - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(180);
  });

  it('reuses the access token on the second call', async () => {
    nock(LOGIN).post('/services/oauth2/token').once().reply(200, tokenReply('tok-1'));
    nock(INSTANCE).get(USAGE_PATH).twice().reply(200, {}, usageHeaders);
    const client = createSalesforceClient(cfg);
    await client.getApiUsage();
    await client.getApiUsage();
    expect(nock.isDone()).toBe(true);
  });

  it('re-authenticates exactly once on INVALID_SESSION_ID, then succeeds', async () => {
    nock(LOGIN)
      .post('/services/oauth2/token')
      .reply(200, tokenReply('stale'))
      .post('/services/oauth2/token')
      .reply(200, tokenReply('fresh'));
    nock(INSTANCE, { reqheaders: { authorization: 'Bearer stale' } })
      .get(USAGE_PATH)
      .reply(401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired' }]);
    nock(INSTANCE, { reqheaders: { authorization: 'Bearer fresh' } }).get(USAGE_PATH).reply(200, {}, usageHeaders);

    await expect(createSalesforceClient(cfg).getApiUsage()).resolves.toEqual({ dailyApiRequestsRemaining: 14321 });
  });

  it('gives up after one re-auth when the session is still rejected', async () => {
    nock(LOGIN).post('/services/oauth2/token').twice().reply(200, tokenReply('tok'));
    nock(INSTANCE)
      .get(USAGE_PATH)
      .twice()
      .reply(401, [{ errorCode: 'INVALID_SESSION_ID', message: 'Session expired' }]);
    await expect(createSalesforceClient(cfg).getApiUsage()).rejects.toBeInstanceOf(SalesforceError);
  });

  it('maps invalid_grant to a non-retryable SalesforceError without secrets in the message', async () => {
    nock(LOGIN).post('/services/oauth2/token').reply(400, { error: 'invalid_grant', error_description: 'user hasn\'t approved this consumer' });
    const err = await createSalesforceClient(cfg).getApiUsage().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SalesforceError);
    expect((err as SalesforceError).retryable).toBe(false);
    expect((err as Error).message).not.toMatch(/BEGIN|assertion|client-id-1/);
  });

  it('treats a 5xx from the token endpoint as retryable', async () => {
    nock(LOGIN).post('/services/oauth2/token').reply(503, 'unavailable');
    const err = await createSalesforceClient(cfg).getApiUsage().catch((e: unknown) => e);
    expect((err as SalesforceError).retryable).toBe(true);
  });

  it('names SF_PRIVATE_KEY_PATH when the key file is missing and never touches the network', async () => {
    const client = createSalesforceClient({ ...cfg, privateKeyPath: '/nonexistent/dir/server.key' });
    const err = await client.getApiUsage().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SalesforceError);
    expect((err as Error).message).toContain('SF_PRIVATE_KEY_PATH');
    expect((err as Error).message).not.toContain('BEGIN');
  });

  it('returns null when the response has no Sforce-Limit-Info header', async () => {
    nock(LOGIN).post('/services/oauth2/token').reply(200, tokenReply('tok-1'));
    nock(INSTANCE).get(USAGE_PATH).reply(200, {});
    await expect(createSalesforceClient(cfg).getApiUsage()).resolves.toEqual({ dailyApiRequestsRemaining: null });
  });

  it('does not read the key or touch the network when constructed', () => {
    expect(() => createSalesforceClient({ ...cfg, privateKeyPath: '/nonexistent/server.key' })).not.toThrow();
  });
});
