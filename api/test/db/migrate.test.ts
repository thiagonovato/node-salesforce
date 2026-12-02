import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { getTestPool, resetDb } from '../helpers/db.js';

const dir = path.resolve(process.cwd(), 'migrations');

describe('migrations', () => {
  afterAll(async () => (await getTestPool()).end());

  it('applies migrations once', async () => {
    const pool = await getTestPool();
    expect(await runMigrations(pool, dir)).toEqual([]);
  });

  it('tables exist', async () => {
    const pool = await getTestPool();
    for (const t of ['leads_inbox', 'consent_records', 'dnc_numbers', 'schema_migrations']) {
      const r = await pool.query('select to_regclass($1) as r', [t]);
      expect(r.rows[0].r).not.toBeNull();
    }
  });

  it('consent_records is insert-only', async () => {
    const pool = await getTestPool();
    await resetDb(pool);
    await pool.query(
      `insert into consent_records (source, external_lead_id, decision) values ('facebook','x','accepted')`,
    );
    await expect(pool.query(`update consent_records set reason = 'x'`)).rejects.toThrow(/insert-only/);
    await expect(pool.query('delete from consent_records')).rejects.toThrow(/insert-only/);
    await resetDb(pool);
  });

  it('dnc seed present', async () => {
    const pool = await getTestPool();
    const r = await pool.query('select count(*)::int as n from dnc_numbers');
    expect(r.rows[0].n).toBeGreaterThanOrEqual(2);
  });
});
