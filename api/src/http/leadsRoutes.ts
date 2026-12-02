import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { Config } from '../config.js';
import { acceptLead, findExisting, getLead, isOnDnc, recordRejection } from '../leads/repository.js';
import { LEAD_SOURCES, leadPayloadSchema, type LeadSource } from '../leads/schema.js';
import { evaluateTcpa } from '../leads/tcpaGate.js';
import { verifySignature } from './hmac.js';

const isLeadSource = (v: unknown): v is LeadSource =>
  typeof v === 'string' && (LEAD_SOURCES as readonly string[]).includes(v);

export function registerLeadsRoutes(app: FastifyInstance, pool: pg.Pool, config: Config): void {
  // Fastify ships a default text/plain parser; only JSON is accepted here (others → 415).
  app.removeContentTypeParser('text/plain');
  // Raw buffer so HMAC is verified on the exact bytes sent, before any parsing.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.post('/webhooks/leads', async (req, reply) => {
    const raw = req.body as Buffer;
    const headerSource = req.headers['x-source'];
    if (!isLeadSource(headerSource)) return reply.code(401).send({ error: 'UNAUTHORIZED' });
    const sig = req.headers['x-signature'];
    if (!verifySignature(raw, typeof sig === 'string' ? sig : undefined, config.webhookSecrets[headerSource])) {
      return reply.code(401).send({ error: 'UNAUTHORIZED' });
    }

    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      return reply.code(400).send({ error: 'INVALID_JSON' });
    }

    const parsed = leadPayloadSchema.safeParse(json);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
      return reply.code(400).send({ error: 'INVALID_PAYLOAD', fields });
    }
    const lead = parsed.data;
    // One sender must not inject leads as another.
    if (lead.source !== headerSource) return reply.code(401).send({ error: 'UNAUTHORIZED' });

    // Replays are answered from what was stored, before the gate runs: consent and DNC were judged when
    // the lead was first accepted, and a retry must not contradict that or add a second consent record.
    const existing = await findExisting(pool, lead.source, lead.externalLeadId);
    if (existing) return reply.code(200).send(existing);

    const gate = await evaluateTcpa(lead, (phone) => isOnDnc(pool, phone));
    if (!gate.accepted) {
      await recordRejection(pool, lead, gate);
      req.log.info({ source: lead.source, reason: gate.reason }, 'lead.rejected');
      return reply.code(422).send({ error: 'REJECTED', reason: gate.reason });
    }

    const result = await acceptLead(pool, lead, gate.phoneE164);
    req.log.info({ leadId: result.id, created: result.created }, 'lead.accepted');
    return reply.code(result.created ? 202 : 200).send({ id: result.id, status: result.status });
  });

  app.get<{ Params: { id: string } }>('/leads/:id', async (req, reply) => {
    const lead = await getLead(pool, req.params.id);
    if (!lead) return reply.code(404).send({ error: 'NOT_FOUND' });
    return lead;
  });
}
