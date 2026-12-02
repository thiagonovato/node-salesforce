import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { setDefaultRule } from '../src/routing/router.js';

const owners = (process.env.ROUTING_OWNER_IDS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (owners.length === 0) {
  console.error('Set ROUTING_OWNER_IDS to a comma-separated list of Salesforce User Ids.');
  process.exit(1);
}

const config = loadConfig(process.env);
const pool = createPool(config.databaseUrl);
await runMigrations(pool, config.migrationsDir);
await setDefaultRule(pool, owners);
console.log(`default routing rule set with ${owners.length} owner(s)`);
await pool.end();
