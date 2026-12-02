import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { getTestPool } from '../helpers/db.js';

const config = loadConfig({ DATABASE_URL: 'postgres://x' });
let pool: pg.Pool;
beforeAll(async () => {
  pool = await getTestPool();
});
afterAll(() => pool.end());

describe('GET /health', () => {
  it('200 with stub mode', async () => {
    const app = buildApp({ pool, config, salesforceMode: 'stub', logger: false });
    const res = await app.inject('/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok', salesforce: { mode: 'stub' } });
  });

  it('503 when the database fails', async () => {
    const broken = { query: () => Promise.reject(new Error('down')) } as unknown as pg.Pool;
    const app = buildApp({ pool: broken, config, salesforceMode: 'stub', logger: false });
    const res = await app.inject('/health');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: 'degraded', db: 'error' });
  });

  it('stub mode never calls the Salesforce client', async () => {
    const client = { getApiUsage: () => Promise.reject(new Error('must not be called')) };
    const app = buildApp({ pool, config, salesforceMode: 'stub', salesforceClient: client, logger: false });
    const res = await app.inject('/health');
    expect(res.statusCode).toBe(200);
    expect(res.json().salesforce).toEqual({ mode: 'stub' });
  });

  it('live mode reports auth ok and remaining API calls', async () => {
    const client = { getApiUsage: async () => ({ dailyApiRequestsRemaining: 14321 }) };
    const app = buildApp({ pool, config, salesforceMode: 'live', salesforceClient: client, logger: false });
    const res = await app.inject('/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      status: 'ok',
      db: 'ok',
      salesforce: { mode: 'live', ok: true, dailyApiRequestsRemaining: 14321 },
    });
  });

  it('live mode returns 503 without error text when Salesforce auth fails', async () => {
    const client = { getApiUsage: () => Promise.reject(new Error('secret-token-abc leaked?')) };
    const app = buildApp({ pool, config, salesforceMode: 'live', salesforceClient: client, logger: false });
    const res = await app.inject('/health');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'degraded', db: 'ok', salesforce: { mode: 'live', ok: false } });
    expect(res.body).not.toContain('secret-token');
  });

  describe('Salesforce limits cache', () => {
    afterEach(() => vi.useRealTimers());

    it('reads Salesforce API usage at most once a minute so health polling does not burn the daily API quota', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      let calls = 0;
      const client = { getApiUsage: async () => ({ dailyApiRequestsRemaining: ++calls }) };
      const app = buildApp({ pool, config, salesforceMode: 'live', salesforceClient: client, logger: false });
      await app.inject('/health');
      await app.inject('/health');
      expect(calls).toBe(1);
      vi.setSystemTime(Date.now() + 61_000);
      const res = await app.inject('/health');
      expect(calls).toBe(2);
      expect(res.json().salesforce.dailyApiRequestsRemaining).toBe(2);
    });

    it('does not cache failures', async () => {
      let calls = 0;
      const client = {
        getApiUsage: async () => {
          calls++;
          throw new Error('down');
        },
      };
      const app = buildApp({ pool, config, salesforceMode: 'live', salesforceClient: client, logger: false });
      await app.inject('/health');
      await app.inject('/health');
      expect(calls).toBe(2);
    });
  });
});
