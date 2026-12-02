import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { sign } from '../../src/http/hmac.js';
import { validLead } from '../fixtures/lead.js';
import { getTestPool, resetDb } from '../helpers/db.js';

const config = loadConfig({
  DATABASE_URL: 'postgres://x',
  WEBHOOK_SECRET_FACEBOOK: 'fb-secret',
  WEBHOOK_SECRET_GOOGLE: 'g-secret',
});
let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
  pool = await getTestPool();
  app = buildApp({ pool, config, salesforceMode: 'stub', logger: false });
});
beforeEach(() => resetDb(pool));
afterAll(async () => {
  await app.close();
  await pool.end();
});

interface Opts {
  source?: string | null;
  secret?: string;
  contentType?: string;
  raw?: string;
}
function post(body: unknown, opts: Opts = {}) {
  const raw = opts.raw ?? JSON.stringify(body);
  const source = opts.source === undefined ? 'facebook' : opts.source;
  const headers: Record<string, string> = {
    'content-type': opts.contentType ?? 'application/json',
    'x-signature': sign(raw, opts.secret ?? 'fb-secret'),
  };
  if (source) headers['x-source'] = source;
  return app.inject({ method: 'POST', url: '/webhooks/leads', headers, payload: raw });
}
const count = async (t: string) =>
  (await pool.query(`select count(*)::int as n from ${t}`)).rows[0].n as number;

describe('POST /webhooks/leads', () => {
  it('202 for a valid signed lead, then GET shows pending', async () => {
    const res = await post(validLead());
    expect(res.statusCode).toBe(202);
    const { id, status } = res.json();
    expect(status).toBe('pending');
    const get = await app.inject(`/leads/${id}`);
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ id, status: 'pending', attempts: 0 });
  });

  it('200 with same id for a duplicate', async () => {
    const a = await post(validLead());
    const b = await post(validLead());
    expect(b.statusCode).toBe(200);
    expect(b.json().id).toBe(a.json().id);
  });

  it('concurrent duplicates create one row', async () => {
    const [a, b] = await Promise.all([post(validLead()), post(validLead())]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 202]);
    expect(a.json().id).toBe(b.json().id);
    expect(await count('leads_inbox')).toBe(1);
  });

  it('replaying an accepted lead returns 200 even if consent is now missing', async () => {
    const a = await post(validLead());
    const { consent: _c, ...noConsent } = validLead();
    const b = await post(noConsent);
    expect(b.statusCode).toBe(200);
    expect(b.json()).toEqual({ id: a.json().id, status: 'pending' });
    expect(await count('consent_records')).toBe(1);
  });

  it('replaying an accepted lead returns 200 even if the number is now on DNC', async () => {
    const a = await post(validLead());
    await pool.query(`insert into dnc_numbers (phone_e164) values ('+19415551234')`);
    try {
      const b = await post(validLead());
      expect(b.statusCode).toBe(200);
      expect(b.json().id).toBe(a.json().id);
    } finally {
      await pool.query(`delete from dnc_numbers where phone_e164 = '+19415551234'`);
    }
  });

  it('400 (not 500) for NUL bytes and out-of-range timestamps', async () => {
    const nul = await post({ ...validLead(), postalCode: '3\u00004202' });
    expect(nul.statusCode).toBe(400);
    const l = validLead();
    l.consent = { ...l.consent, timestamp: '0000-01-01T00:00:00Z' };
    const year0 = await post(l);
    expect(year0.statusCode).toBe(400);
    expect(year0.payload).not.toContain('0000-01-01');
    expect(await count('leads_inbox')).toBe(0);
  });

  it('401 for bad signature', async () => {
    expect((await post(validLead(), { secret: 'wrong' })).statusCode).toBe(401);
  });
  it('401 for missing X-Source', async () => {
    expect((await post(validLead(), { source: null })).statusCode).toBe(401);
  });
  it('401 for unknown X-Source', async () => {
    expect((await post(validLead(), { source: 'tiktok' })).statusCode).toBe(401);
  });
  it('401 when signed with another source secret (body says facebook)', async () => {
    const res = await post(validLead(), { source: 'google', secret: 'g-secret' });
    expect(res.statusCode).toBe(401);
    expect(await count('leads_inbox')).toBe(0);
  });

  it('400 INVALID_JSON', async () => {
    const res = await post(null, { raw: '{not json' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'INVALID_JSON' });
  });

  it('400 INVALID_PAYLOAD lists field paths and echoes no values', async () => {
    const res = await post({ ...validLead(), email: 'secret-person@nope' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('INVALID_PAYLOAD');
    expect(res.json().fields).toContain('email');
    expect(res.payload).not.toContain('secret-person');
  });

  it('415 for text/plain', async () => {
    const res = await post(validLead(), { contentType: 'text/plain' });
    expect(res.statusCode).toBe(415);
  });

  it('413 for a 100 KB body', async () => {
    const res = await post(null, { raw: JSON.stringify({ pad: 'x'.repeat(100 * 1024) }) });
    expect(res.statusCode).toBe(413);
  });

  it('422 CONSENT_MISSING is stored as a rejection', async () => {
    const { consent: _c, ...noConsent } = validLead();
    const res = await post(noConsent);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: 'REJECTED', reason: 'CONSENT_MISSING' });
    const rows = (await pool.query('select decision, reason from consent_records')).rows;
    expect(rows).toEqual([{ decision: 'rejected', reason: 'CONSENT_MISSING' }]);
    expect(await count('leads_inbox')).toBe(0);
  });

  it('422 ON_DNC', async () => {
    const res = await post({ ...validLead(), phone: '+19415550000' });
    expect(res.statusCode).toBe(422);
    expect(res.json().reason).toBe('ON_DNC');
  });

  it('422 INVALID_PHONE for a non-US number', async () => {
    const res = await post({ ...validLead(), phone: '+442079460958' });
    expect(res.statusCode).toBe(422);
    expect(res.json().reason).toBe('INVALID_PHONE');
  });
});

describe('GET /leads/:id', () => {
  it('404 for unknown id and for non-uuid', async () => {
    expect((await app.inject('/leads/00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
    const res = await app.inject('/leads/not-a-uuid');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'NOT_FOUND' });
  });
});
