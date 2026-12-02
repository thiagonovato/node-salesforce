import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { loggerOptions } from '../src/logger.js';

describe('loggerOptions', () => {
  it('redacts PII fields', () => {
    let out = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const log = pino(loggerOptions('info'), stream);
    log.info({ lead: { phone: '+19415551234', email: 'a@b.co', firstName: 'Jane' } }, 'x');
    expect(out).toContain('[Redacted]');
    expect(out).not.toContain('+19415551234');
    expect(out).not.toContain('a@b.co');
    expect(out).not.toContain('Jane');
  });

  it('does not serialize the client IP on requests', () => {
    let out = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    });
    const log = pino(loggerOptions('info'), stream);
    log.info(
      { req: { method: 'POST', url: '/x', remoteAddress: '203.0.113.9', headers: { 'x-signature': 'sha256=abc' } } },
      'req',
    );
    expect(out).not.toContain('203.0.113.9');
    expect(out).not.toContain('sha256=abc');
  });
});
