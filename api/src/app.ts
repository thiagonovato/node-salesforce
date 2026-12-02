import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type pg from 'pg';
import type { Config } from './config.js';
import { registerHealthRoutes } from './http/healthRoutes.js';
import { registerLeadsRoutes } from './http/leadsRoutes.js';
import { loggerOptions } from './logger.js';

export interface AppDeps {
  pool: pg.Pool;
  config: Config;
  salesforceMode: string;
  logger?: FastifyServerOptions['logger'];
}

const BODY_LIMIT = 64 * 1024;

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? loggerOptions(deps.config.logLevel),
    bodyLimit: BODY_LIMIT,
  });
  registerHealthRoutes(app, deps.pool, deps.salesforceMode);
  registerLeadsRoutes(app, deps.pool, deps.config);
  return app;
}
