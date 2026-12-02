import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type pg from 'pg';
import type { Config } from './config.js';
import { registerHealthRoutes } from './http/healthRoutes.js';
import { registerLeadsRoutes } from './http/leadsRoutes.js';
import { loggerOptions } from './logger.js';
import type { SalesforceClient } from './salesforce/client.js';

export interface AppDeps {
  pool: pg.Pool;
  config: Config;
  salesforceMode: string;
  /** Present only in live mode; /health uses it to check auth and API limits. */
  salesforceClient?: SalesforceClient | null;
  logger?: FastifyServerOptions['logger'];
}

const BODY_LIMIT = 64 * 1024;

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? loggerOptions(deps.config.logLevel),
    bodyLimit: BODY_LIMIT,
  });
  // Never serialize driver errors: they can carry row data (phone, email) in message/where/detail.
  app.setErrorHandler((err: { statusCode?: number; code?: string }, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) {
      req.log.error({ code: err.code }, 'request.error');
      return reply.code(500).send({ error: 'INTERNAL' });
    }
    return reply.code(status).send({ error: err.code ?? 'BAD_REQUEST' });
  });
  registerHealthRoutes(app, deps.pool, deps.salesforceMode, deps.salesforceClient ?? null);
  registerLeadsRoutes(app, deps.pool, deps.config);
  return app;
}
