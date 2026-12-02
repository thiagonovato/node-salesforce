import type { LeadPayload } from '../../src/leads/schema.js';

export function validLead(): LeadPayload {
  return {
    source: 'facebook',
    externalLeadId: 'fb-123456',
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane@example.com',
    phone: '(941) 555-1234',
    state: 'FL',
    postalCode: '34202',
    campaign: 'fl-solar-q4',
    adId: 'a-987',
    consent: {
      given: true,
      text: 'By clicking Submit I agree that TerraMark may call/text me.',
      timestamp: '2026-12-01T14:03:00Z',
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0',
      pageUrl: 'https://example.com/solar',
      certificateUrl: 'https://cert.trustedform.com/abc',
    },
  };
}
