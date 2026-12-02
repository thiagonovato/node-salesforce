import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { LeadSource } from './leads/schema.js';


export interface Config {
  port: number;
  logLevel: string;
  databaseUrl: string;
  migrationsDir: string;
  salesforceMode: 'stub' | 'live';
  /** Non-null only when salesforceMode is 'live'. */
  salesforce: { loginUrl: string; clientId: string; username: string; privateKeyPath: string } | null;
  syncPollIntervalMs: number;
  syncMaxAttempts: number;
  webhookSecrets: Record<LeadSource, string[]>;
}

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().default('info'),
  DATABASE_URL: z.string().min(1),
  MIGRATIONS_DIR: z.string().default('migrations'),
  SALESFORCE_MODE: z.enum(['stub', 'live']).default('stub'),
  SF_LOGIN_URL: z.string().default('https://login.salesforce.com'),
  SF_CLIENT_ID: z.string().default(''),
  SF_USERNAME: z.string().default(''),
  SF_PRIVATE_KEY_PATH: z.string().default(''),
  SYNC_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  SYNC_MAX_ATTEMPTS: z.coerce.number().int().positive().default(12),
  WEBHOOK_SECRET_FACEBOOK: z.string().default(''),
  WEBHOOK_SECRET_GOOGLE: z.string().default(''),
  WEBHOOK_SECRET_LANDING_PAGE: z.string().default(''),
}).superRefine((e, ctx) => {
  if (e.SALESFORCE_MODE !== 'live') return;
  for (const key of ['SF_CLIENT_ID', 'SF_USERNAME', 'SF_PRIVATE_KEY_PATH'] as const) {
    if (!e[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'required in live mode' });
  }
});

const expandHome = (p: string): string =>
  p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;

const splitSecrets = (v: string): string[] =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const vars = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid configuration: ${vars}`);
  }
  const e = parsed.data;
  return {
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    migrationsDir: path.resolve(process.cwd(), e.MIGRATIONS_DIR),
    salesforceMode: e.SALESFORCE_MODE,
    salesforce:
      e.SALESFORCE_MODE === 'live'
        ? {
            loginUrl: e.SF_LOGIN_URL,
            clientId: e.SF_CLIENT_ID,
            username: e.SF_USERNAME,
            privateKeyPath: expandHome(e.SF_PRIVATE_KEY_PATH),
          }
        : null,
    syncPollIntervalMs: e.SYNC_POLL_INTERVAL_MS,
    syncMaxAttempts: e.SYNC_MAX_ATTEMPTS,
    webhookSecrets: {
      facebook: splitSecrets(e.WEBHOOK_SECRET_FACEBOOK),
      google: splitSecrets(e.WEBHOOK_SECRET_GOOGLE),
      landing_page: splitSecrets(e.WEBHOOK_SECRET_LANDING_PAGE),
    },
  };
}
