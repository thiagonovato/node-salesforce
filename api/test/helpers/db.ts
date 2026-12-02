import path from 'node:path';
import type pg from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';

const TEST_URL =
  process.env.DATABASE_URL_TEST ?? 'postgres://terramark:terramark@localhost:5432/terramark_test';

let pool: pg.Pool | undefined;
let migrated: Promise<unknown> | undefined;

export async function getTestPool(): Promise<pg.Pool> {
  pool ??= createPool(TEST_URL);
  migrated ??= runMigrations(pool, path.resolve(process.cwd(), 'migrations'));
  await migrated;
  return pool;
}

/** Truncates data tables; keeps seeded dnc_numbers. consent_records has an insert-only trigger on UPDATE/DELETE, TRUNCATE is not blocked. */
export async function resetDb(p: pg.Pool): Promise<void> {
  await p.query('truncate consent_records, leads_inbox cascade');
}
