import pg from 'pg';

export interface PoolLogger {
  error(obj: object, msg: string): void;
}

export function createPool(databaseUrl: string, log?: PoolLogger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15_000,
  });
  // An idle client can error (e.g. Postgres restarts). Without a listener Node would crash the process.
  // Log only the code: driver messages can carry data.
  pool.on('error', (err) => {
    log?.error({ code: (err as { code?: string }).code }, 'db.idle_client_error');
  });
  return pool;
}
