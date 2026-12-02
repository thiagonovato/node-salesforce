import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  acceptLead,
  claimPending,
  findExisting,
  getLead,
  isOnDnc,
  markFailed,
  markRetry,
  markSynced,
  recordRejection,
} from '../../src/leads/repository.js';
import { validLead } from '../fixtures/lead.js';
import { getTestPool, resetDb } from '../helpers/db.js';

const PHONE = '+19415551234';
let pool: pg.Pool;

const count = async (t: string) =>
  (await pool.query(`select count(*)::int as n from ${t}`)).rows[0].n as number;

beforeAll(async () => {
  pool = await getTestPool();
});
beforeEach(() => resetDb(pool));
afterAll(() => pool.end());

describe('repository', () => {
  it('isOnDnc checks the seed list', async () => {
    expect(await isOnDnc(pool, '+19415550000')).toBe(true);
    expect(await isOnDnc(pool, PHONE)).toBe(false);
  });

  it('acceptLead creates row and accepted consent record', async () => {
    const r = await acceptLead(pool, validLead(), PHONE);
    expect(r).toMatchObject({ created: true, status: 'pending' });
    expect(await count('leads_inbox')).toBe(1);
    const c = await pool.query('select lead_id, decision from consent_records');
    expect(c.rows).toEqual([{ lead_id: r.id, decision: 'accepted' }]);
  });

  it('acceptLead is idempotent', async () => {
    const a = await acceptLead(pool, validLead(), PHONE);
    const b = await acceptLead(pool, validLead(), PHONE);
    expect(b).toMatchObject({ id: a.id, created: false });
    expect(await count('leads_inbox')).toBe(1);
    expect(await count('consent_records')).toBe(1);
  });

  it('recordRejection stores reason and no lead', async () => {
    await recordRejection(pool, validLead(), { accepted: false, reason: 'ON_DNC', phoneE164: PHONE });
    const c = await pool.query('select decision, reason, lead_id from consent_records');
    expect(c.rows).toEqual([{ decision: 'rejected', reason: 'ON_DNC', lead_id: null }]);
    expect(await count('leads_inbox')).toBe(0);
  });

  it('claimPending claims due rows and increments attempts', async () => {
    await acceptLead(pool, validLead(), PHONE);
    const claimed = await claimPending(pool, 10, 60);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({
      source: 'facebook',
      externalLeadId: 'fb-123456',
      phoneE164: PHONE,
      attempts: 1,
      email: 'jane@example.com',
    });
    expect(claimed[0]!.consent?.text).toContain('TerraMark');
  });

  it('claimed row is not reclaimed during lease', async () => {
    await acceptLead(pool, validLead(), PHONE);
    await claimPending(pool, 10, 60);
    expect(await claimPending(pool, 10, 60)).toEqual([]);
  });

  it('claimed row is reclaimable after lease expires', async () => {
    const { id } = await acceptLead(pool, validLead(), PHONE);
    await claimPending(pool, 10, 60);
    await pool.query(`update leads_inbox set next_attempt_at = now() - interval '1 second' where id = $1`, [id]);
    const again = await claimPending(pool, 10, 60);
    expect(again).toHaveLength(1);
    expect(again[0]!.attempts).toBe(2);
  });

  it('parallel claims never return the same row', async () => {
    for (let i = 0; i < 10; i++) {
      await acceptLead(pool, { ...validLead(), externalLeadId: `fb-${i}` }, PHONE);
    }
    const batches = await Promise.all([
      claimPending(pool, 5, 60),
      claimPending(pool, 5, 60),
      claimPending(pool, 5, 60),
    ]);
    const ids = batches.flat().map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(10);
  });

  it('markRetry / markFailed / markSynced update state for the current claim', async () => {
    const { id } = await acceptLead(pool, validLead(), PHONE);
    await claimPending(pool, 1, 60);
    const when = new Date(Date.now() + 60_000);
    expect(await markRetry(pool, id, 1, 'boom', when)).toBe(true);
    expect(await getLead(pool, id)).toMatchObject({ status: 'pending', lastError: 'boom', attempts: 1 });
    expect(await markSynced(pool, id, 1, '00Qabc')).toBe(true);
    expect(await getLead(pool, id)).toMatchObject({ status: 'synced', salesforceId: '00Qabc', lastError: null });
  });

  it('markSynced stores owner_id and needs_review when given, and leaves them default otherwise', async () => {
    const { id } = await acceptLead(pool, validLead(), PHONE);
    await claimPending(pool, 1, 60);
    expect(await markSynced(pool, id, 1, '00Q1', { ownerId: '005X', needsReview: true })).toBe(true);
    const row = await pool.query('select owner_id, needs_review from leads_inbox where id = $1', [id]);
    expect(row.rows[0]).toEqual({ owner_id: '005X', needs_review: true });

    const other = await acceptLead(pool, { ...validLead(), externalLeadId: 'fb-other' }, PHONE);
    await claimPending(pool, 1, 60);
    expect(await markSynced(pool, other.id, 1, '00Q2')).toBe(true);
    const row2 = await pool.query('select owner_id, needs_review from leads_inbox where id = $1', [other.id]);
    expect(row2.rows[0]).toEqual({ owner_id: null, needs_review: false });
  });

  it('markFailed moves a claimed lead to failed', async () => {
    const { id } = await acceptLead(pool, validLead(), PHONE);
    await claimPending(pool, 1, 60);
    expect(await markFailed(pool, id, 1, 'dead')).toBe(true);
    expect(await getLead(pool, id)).toMatchObject({ status: 'failed', lastError: 'dead' });
  });

  it('a stale worker cannot overwrite a lead another worker already synced', async () => {
    const { id } = await acceptLead(pool, validLead(), PHONE);
    await claimPending(pool, 1, 60); // worker A, attempts = 1
    await pool.query(`update leads_inbox set next_attempt_at = now() - interval '1 second' where id = $1`, [id]);
    await claimPending(pool, 1, 60); // worker B reclaims, attempts = 2
    expect(await markSynced(pool, id, 2, '00QB')).toBe(true);
    expect(await markFailed(pool, id, 1, 'A: timeout')).toBe(false);
    expect(await markRetry(pool, id, 1, 'A: timeout', new Date())).toBe(false);
    expect(await markSynced(pool, id, 1, '00QA')).toBe(false);
    expect(await getLead(pool, id)).toMatchObject({ status: 'synced', salesforceId: '00QB', lastError: null });
  });

  it('findExisting returns the stored lead for a (source, externalLeadId) pair', async () => {
    const { id } = await acceptLead(pool, validLead(), PHONE);
    expect(await findExisting(pool, 'facebook', 'fb-123456')).toEqual({ id, status: 'pending' });
    expect(await findExisting(pool, 'google', 'fb-123456')).toBeNull();
  });

  it('getLead returns null for unknown and non-uuid ids', async () => {
    expect(await getLead(pool, '00000000-0000-0000-0000-000000000000')).toBeNull();
    expect(await getLead(pool, 'not-a-uuid')).toBeNull();
  });
});
