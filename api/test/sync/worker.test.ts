import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptLead, getLead } from '../../src/leads/repository.js';
import { SalesforceError, type SalesforceGateway } from '../../src/salesforce/gateway.js';
import { StubSalesforceGateway } from '../../src/salesforce/stubGateway.js';
import { processBatch, startWorker } from '../../src/sync/worker.js';
import { validLead } from '../fixtures/lead.js';
import { getTestPool, resetDb } from '../helpers/db.js';

let pool: pg.Pool;
const log = { info: vi.fn(), error: vi.fn() };

beforeAll(async () => {
  pool = await getTestPool();
});
beforeEach(() => resetDb(pool));
afterAll(() => pool.end());

const seed = (n = 1) =>
  Promise.all(
    Array.from({ length: n }, (_, i) =>
      acceptLead(pool, { ...validLead(), externalLeadId: `fb-${i}` }, '+19415551234'),
    ),
  );
const gw = (fn: SalesforceGateway['upsertLead']): SalesforceGateway => ({ mode: 'test', upsertLead: fn });

describe('processBatch', () => {
  it('syncs pending lead with stub', async () => {
    const [{ id }] = await seed();
    const res = await processBatch({ pool, gateway: new StubSalesforceGateway(log), maxAttempts: 3, log });
    expect(res).toEqual({ synced: 1, retried: 0, failed: 0 });
    const lead = await getLead(pool, id!);
    expect(lead?.status).toBe('synced');
    expect(lead?.salesforceId?.startsWith('00Q')).toBe(true);
  });

  it('retryable error schedules retry', async () => {
    const [{ id }] = await seed();
    const now = new Date('2026-12-01T00:00:00Z');
    const res = await processBatch({
      pool,
      gateway: gw(async () => {
        throw new SalesforceError('rate limited', true);
      }),
      maxAttempts: 3,
      log,
      now: () => now,
      random: () => 0.5,
    });
    expect(res.retried).toBe(1);
    const lead = await getLead(pool, id!);
    expect(lead).toMatchObject({ status: 'pending', attempts: 1, lastError: 'rate limited' });
    const row = await pool.query('select next_attempt_at from leads_inbox where id = $1', [id]);
    expect(new Date(row.rows[0].next_attempt_at).getTime()).toBe(now.getTime() + 500);
  });

  it('plain network error is treated as retryable', async () => {
    const [{ id }] = await seed();
    await processBatch({
      pool,
      gateway: gw(async () => {
        throw new Error('ECONNRESET');
      }),
      maxAttempts: 3,
      log,
    });
    expect((await getLead(pool, id!))?.status).toBe('pending');
  });

  it('non-retryable error fails immediately', async () => {
    const [{ id }] = await seed();
    const res = await processBatch({
      pool,
      gateway: gw(async () => {
        throw new SalesforceError('bad field', false);
      }),
      maxAttempts: 3,
      log,
    });
    expect(res.failed).toBe(1);
    expect(await getLead(pool, id!)).toMatchObject({ status: 'failed', lastError: 'bad field' });
  });

  it('fails after maxAttempts', async () => {
    const [{ id }] = await seed();
    await processBatch({
      pool,
      gateway: gw(async () => {
        throw new SalesforceError('down', true);
      }),
      maxAttempts: 1,
      log,
    });
    expect((await getLead(pool, id!))?.status).toBe('failed');
  });

  it('one failing lead does not block others', async () => {
    const [a, b] = await seed(2);
    let first = true;
    await processBatch({
      pool,
      gateway: gw(async () => {
        if (first) {
          first = false;
          throw new SalesforceError('x', false);
        }
        return { salesforceId: '00Qok', created: true };
      }),
      maxAttempts: 3,
      log,
    });
    const statuses = [(await getLead(pool, a!.id))!.status, (await getLead(pool, b!.id))!.status].sort();
    expect(statuses).toEqual(['failed', 'synced']);
  });
});

describe('startWorker', () => {
  it('stop waits for the in-flight batch', async () => {
    const [{ id }] = await seed();
    const worker = startWorker(
      {
        pool,
        gateway: gw(async () => {
          await new Promise((r) => setTimeout(r, 150));
          return { salesforceId: '00Qslow', created: true };
        }),
        maxAttempts: 3,
        log,
      },
      10,
    );
    await new Promise((r) => setTimeout(r, 60));
    await worker.stop();
    expect((await getLead(pool, id!))?.status).toBe('synced');
  });
});
