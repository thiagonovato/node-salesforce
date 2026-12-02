import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createSalesforceClient } from './salesforce/client.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createGateway } from './salesforce/createGateway.js';
import { startWorker } from './sync/worker.js';

const config = loadConfig(process.env);
import pino from 'pino';
import { loggerOptions } from './logger.js';

const bootLog = pino(loggerOptions(config.logLevel));
const pool = createPool(config.databaseUrl, bootLog);

const applied = await runMigrations(pool, config.migrationsDir);
const salesforceClient = config.salesforce ? createSalesforceClient(config.salesforce) : null;
const app = buildApp({ pool, config, salesforceMode: config.salesforceMode, salesforceClient });
for (const f of applied) app.log.info({ migration: f }, 'migration.applied');

// Stub mode logs through the app logger so its line shows up in the API terminal.
const worker = startWorker(
  {
    pool,
    gateway: createGateway(config, { client: salesforceClient, pool, log: app.log }),
    maxAttempts: config.syncMaxAttempts,
    log: app.log,
  },
  config.syncPollIntervalMs,
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutdown');
  await worker.stop();
  await app.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: '0.0.0.0', port: config.port });
