import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';

export function sign(rawBody: Buffer | string, secret: string): string {
  return PREFIX + createHmac('sha256', secret).update(rawBody).digest('hex');
}

/** Constant-time check of `sha256=<hex>` against any of the accepted secrets (rotation). */
export function verifySignature(rawBody: Buffer, header: string | undefined, secrets: string[]): boolean {
  if (!header || !header.startsWith(PREFIX)) return false;
  const given = Buffer.from(header);
  let ok = false;
  for (const secret of secrets) {
    const expected = Buffer.from(sign(rawBody, secret));
    if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
  }
  return ok;
}
