import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { SalesforceClient } from '../salesforce/client.js';

type SalesforceHealth =
  | { mode: string }
  | { mode: 'live'; ok: true; dailyApiRequestsRemaining: number | null }
  | { mode: 'live'; ok: false };

export function registerHealthRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  salesforceMode: string,
  salesforceClient: SalesforceClient | null = null,
): void {
  async function salesforceHealth(): Promise<SalesforceHealth> {
    if (salesforceMode !== 'live' || !salesforceClient) return { mode: salesforceMode };
    try {
      const { dailyApiRequestsRemaining } = await salesforceClient.getLimits();
      return { mode: 'live', ok: true, dailyApiRequestsRemaining };
    } catch (err) {
      // SalesforceError messages are safe (no secrets), but the body never echoes them anyway.
      app.log.error({ err: (err as Error).message }, 'health.salesforce_failed');
      return { mode: 'live', ok: false };
    }
  }

  app.get('/health', async (_req, reply) => {
    const salesforce = await salesforceHealth();
    try {
      await pool.query('select 1');
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'health.db_failed');
      return reply.code(503).send({ status: 'degraded', db: 'error', salesforce });
    }
    if ('ok' in salesforce && !salesforce.ok) {
      return reply.code(503).send({ status: 'degraded', db: 'ok', salesforce });
    }
    return { status: 'ok', db: 'ok', salesforce };
  });
}
