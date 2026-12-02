import { randomUUID } from 'node:crypto';
import { sign } from '../src/http/hmac.js';

const args = new Set(process.argv.slice(2));
const port = process.env.PORT ?? '3000';
const secret = process.env.WEBHOOK_SECRET_FACEBOOK || 'dev-facebook-secret';

const lead: Record<string, unknown> = {
  source: 'facebook',
  externalLeadId: args.has('--dup') ? 'fb-demo-dup' : `fb-${randomUUID().slice(0, 8)}`,
  firstName: 'Jane',
  lastName: 'Doe',
  // --new-person: a different phone AND email each run (dedupe matches on either), so it is a new person and gets routed to the next owner.
  email: args.has('--new-person') ? `jane+${randomUUID().slice(0, 8)}@example.com` : 'jane@example.com',
  phone: args.has('--dnc')
    ? '+19415550000'
    : args.has('--new-person')
      ? `(941) 555-${String(2000 + Math.floor(Math.random() * 7999))}`
      : '(941) 555-1234',
  state: 'FL',
  postalCode: '34202',
  campaign: 'fl-solar-q4',
  adId: 'a-987',
  consent: {
    given: true,
    text: 'By clicking Submit I agree that TerraMark may call/text me.',
    timestamp: new Date().toISOString(),
    ip: '203.0.113.10',
    userAgent: 'send-lead-script',
    pageUrl: 'https://example.com/solar',
    certificateUrl: 'https://cert.trustedform.com/demo',
  },
};
if (args.has('--no-consent')) delete lead.consent;

const body = JSON.stringify(lead);
const res = await fetch(`http://localhost:${port}/webhooks/leads`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-source': 'facebook', 'x-signature': sign(body, secret) },
  body,
});
console.log(res.status, await res.text());
