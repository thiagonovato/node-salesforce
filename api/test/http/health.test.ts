import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
});
