import path from 'node:path';
import { z } from 'zod';

// Moved to leads/schema.ts in Task 3.
export type LeadSource = 'facebook' | 'google' | 'landing_page';

export interface Config {
  port: number;
  logLevel: string;
  databaseUrl: string;
  migrationsDir: string;
  salesforceMode: 'stub';
  syncPollIntervalMs: number;
  syncMaxAttempts: number;
  webhookSecrets: Record<LeadSource, string[]>;
}

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().default('info'),
  DATABASE_URL: z.string().min(1),
  MIGRATIONS_DIR: z.string().default('migrations'),
  SALESFORCE_MODE: z.literal('stub').default('stub'),
  SYNC_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  SYNC_MAX_ATTEMPTS: z.coerce.number().int().positive().default(8),
  WEBHOOK_SECRET_FACEBOOK: z.string().default(''),
  WEBHOOK_SECRET_GOOGLE: z.string().default(''),
  WEBHOOK_SECRET_LANDING_PAGE: z.string().default(''),
});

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
    syncPollIntervalMs: e.SYNC_POLL_INTERVAL_MS,
    syncMaxAttempts: e.SYNC_MAX_ATTEMPTS,
    webhookSecrets: {
      facebook: splitSecrets(e.WEBHOOK_SECRET_FACEBOOK),
      google: splitSecrets(e.WEBHOOK_SECRET_GOOGLE),
      landing_page: splitSecrets(e.WEBHOOK_SECRET_LANDING_PAGE),
    },
  };
}
