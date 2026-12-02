import type { LoggerOptions } from 'pino';

/** Pino options that keep PII out of logs: redacted fields and minimal request serialization (no client IP). */
export function loggerOptions(level: string): LoggerOptions {
  return {
    level,
    redact: {
      paths: [
        '*.phone',
        '*.phoneE164',
        '*.email',
        '*.firstName',
        '*.lastName',
        '*.ip',
        '*.userAgent',
        '*.consent',
        'req.headers["x-signature"]',
      ],
      censor: '[Redacted]',
    },
    serializers: {
      // Default serializer logs remoteAddress; we keep method and url only.
      req: (req: { method?: string; url?: string }) => ({ method: req.method, url: req.url }),
    },
  };
}
