import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('parses defaults', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x', WEBHOOK_SECRET_FACEBOOK: 'a,b' });
    expect(c.port).toBe(3000);
    expect(c.syncPollIntervalMs).toBe(2000);
    expect(c.syncMaxAttempts).toBe(12);
    expect(c.webhookSecrets.facebook).toEqual(['a', 'b']);
    expect(c.webhookSecrets.google).toEqual([]);
  });
  it('throws without DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
  it('rejects unknown SALESFORCE_MODE', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', SALESFORCE_MODE: 'live' })).toThrow(
      /SALESFORCE_MODE/,
    );
  });
  it('migrationsDir defaults to cwd/migrations', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x' });
    expect(c.migrationsDir).toBe(path.resolve(process.cwd(), 'migrations'));
  });
});
