import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pickOwner, setDefaultRule } from '../../src/routing/router.js';
import { getTestPool } from '../helpers/db.js';

let pool: pg.Pool;
beforeAll(async () => {
  pool = await getTestPool();
});
afterAll(() => pool.end());
beforeEach(() => pool.query('truncate routing_rules restart identity'));

const rule = (state: string | null, source: string | null, owners: string[]) =>
  pool.query('insert into routing_rules (state, source, owner_ids) values ($1, $2, $3)', [state, source, owners]);

describe('pickOwner', () => {
  it('prefers the state rule over the source rule over the default', async () => {
    await rule(null, null, ['DEFAULT']);
    await rule(null, 'facebook', ['SOURCE']);
    await rule('FL', null, ['STATE']);
    expect(await pickOwner(pool, { state: 'FL', source: 'facebook' })).toBe('STATE');
    expect(await pickOwner(pool, { state: 'TX', source: 'facebook' })).toBe('SOURCE');
    expect(await pickOwner(pool, { state: 'TX', source: 'google' })).toBe('DEFAULT');
  });

  it('falls through to source and default when the lead has no state', async () => {
    await rule(null, null, ['DEFAULT']);
    await rule(null, 'google', ['SOURCE']);
    expect(await pickOwner(pool, { state: null, source: 'google' })).toBe('SOURCE');
    expect(await pickOwner(pool, { state: null, source: 'facebook' })).toBe('DEFAULT');
  });

  it('returns null when no rule matches', async () => {
    await rule('FL', null, ['STATE']);
    expect(await pickOwner(pool, { state: 'TX', source: 'facebook' })).toBeNull();
  });

  it('rotates through the owners of a rule', async () => {
    await rule(null, null, ['A', 'B']);
    const picks = [];
    for (let i = 0; i < 3; i++) picks.push(await pickOwner(pool, { state: null, source: 'facebook' }));
    expect(picks).toEqual(['A', 'B', 'A']);
  });

  it('splits 20 concurrent picks exactly 10/10 across two owners', async () => {
    await rule(null, null, ['A', 'B']);
    const picks = await Promise.all(
      Array.from({ length: 20 }, () => pickOwner(pool, { state: 'FL', source: 'google' })),
    );
    expect(picks.filter((p) => p === 'A')).toHaveLength(10);
    expect(picks.filter((p) => p === 'B')).toHaveLength(10);
  });
});

describe('setDefaultRule', () => {
  it('rejects an empty owner list', async () => {
    await expect(setDefaultRule(pool, [])).rejects.toThrow(/owner/i);
  });

  it('is idempotent: one default row, counter reset', async () => {
    await setDefaultRule(pool, ['A', 'B']);
    await pickOwner(pool, { state: null, source: 'google' });
    await setDefaultRule(pool, ['C', 'D']);
    const rows = await pool.query('select owner_ids, rr_counter from routing_rules');
    expect(rows.rows).toEqual([{ owner_ids: ['C', 'D'], rr_counter: '0' }]);
    expect(await pickOwner(pool, { state: null, source: 'google' })).toBe('C');
  });
});
