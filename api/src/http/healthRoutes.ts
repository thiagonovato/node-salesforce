import type { FastifyInstance } from 'fastify';
import type pg from 'pg';

export function registerHealthRoutes(app: FastifyInstance, pool: pg.Pool, salesforceMode: string): void {
  app.get('/health', async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { status: 'ok', db: 'ok', salesforce: { mode: salesforceMode } };
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'health.db_failed');
      return reply.code(503).send({ status: 'degraded', db: 'error', salesforce: { mode: salesforceMode } });
    }
  });
}
