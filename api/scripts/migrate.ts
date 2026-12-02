import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';

const config = loadConfig(process.env);
const pool = createPool(config.databaseUrl);
try {
  const applied = await runMigrations(pool, config.migrationsDir);
  for (const f of applied) console.log(`applied ${f}`);
} finally {
  await pool.end();
}
