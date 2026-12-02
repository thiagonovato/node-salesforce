import type pg from 'pg';
import type { GateResult } from './tcpaGate.js';
import type { LeadPayload, LeadSource } from './schema.js';

type Db = pg.Pool | pg.PoolClient;

export type LeadStatus = 'pending' | 'synced' | 'failed';

export interface LeadView {
  id: string;
  status: LeadStatus;
  attempts: number;
  lastError: string | null;
  salesforceId: string | null;
  createdAt: string;
}

export interface ClaimedLead {
  id: string;
  source: LeadSource;
  externalLeadId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phoneE164: string;
  state: string | null;
  postalCode: string | null;
  campaign: string | null;
  adId: string | null;
  attempts: number;
  consent: LeadPayload['consent'];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function isOnDnc(db: Db, phoneE164: string): Promise<boolean> {
  const r = await db.query('select 1 from dnc_numbers where phone_e164 = $1', [phoneE164]);
  return r.rowCount === 1;
}

const consentColumns = (c: LeadPayload['consent']) => [
  c?.given ?? null,
  c?.text ?? null,
  c?.timestamp ?? null,
  c?.ip ?? null,
  c?.userAgent ?? null,
  c?.pageUrl ?? null,
  c?.certificateUrl ?? null,
];

/** Idempotent on (source, external_lead_id). One transaction; the consent record is written only on first insert. */
export async function acceptLead(
  pool: pg.Pool,
  lead: LeadPayload,
  phoneE164: string,
): Promise<{ id: string; created: boolean; status: LeadStatus }> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const ins = await client.query<{ id: string; status: LeadStatus }>(
      `insert into leads_inbox
         (source, external_lead_id, payload, first_name, last_name, email, phone_e164, state, postal_code, campaign, ad_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (source, external_lead_id) do nothing
       returning id, status`,
      [
        lead.source,
        lead.externalLeadId,
        JSON.stringify(lead),
        lead.firstName,
        lead.lastName,
        lead.email ?? null,
        phoneE164,
        lead.state ?? null,
        lead.postalCode ?? null,
        lead.campaign ?? null,
        lead.adId ?? null,
      ],
    );
    const row = ins.rows[0];
    if (row) {
      await client.query(
        `insert into consent_records
           (lead_id, source, external_lead_id, phone_e164, consent_given, consent_text, consent_timestamp,
            ip, user_agent, page_url, certificate_url, decision)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'accepted')`,
        [row.id, lead.source, lead.externalLeadId, phoneE164, ...consentColumns(lead.consent)],
      );
      await client.query('commit');
      return { id: row.id, created: true, status: row.status };
    }
    const existing = await client.query<{ id: string; status: LeadStatus }>(
      'select id, status from leads_inbox where source = $1 and external_lead_id = $2',
      [lead.source, lead.externalLeadId],
    );
    await client.query('commit');
    const e = existing.rows[0]!;
    return { id: e.id, created: false, status: e.status };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function findExisting(
  db: Db,
  source: LeadSource,
  externalLeadId: string,
): Promise<{ id: string; status: LeadStatus } | null> {
  const r = await db.query<{ id: string; status: LeadStatus }>(
    'select id, status from leads_inbox where source = $1 and external_lead_id = $2',
    [source, externalLeadId],
  );
  return r.rows[0] ?? null;
}

export async function recordRejection(
  db: Db,
  lead: LeadPayload,
  result: Extract<GateResult, { accepted: false }>,
): Promise<void> {
  await db.query(
    `insert into consent_records
       (lead_id, source, external_lead_id, phone_e164, consent_given, consent_text, consent_timestamp,
        ip, user_agent, page_url, certificate_url, decision, reason)
     values (null,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'rejected',$11)`,
    [lead.source, lead.externalLeadId, result.phoneE164, ...consentColumns(lead.consent), result.reason],
  );
}

export async function getLead(db: Db, id: string): Promise<LeadView | null> {
  if (!UUID_RE.test(id)) return null;
  const r = await db.query(
    'select id, status, attempts, last_error, sf_lead_id, created_at from leads_inbox where id = $1',
    [id],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    salesforceId: row.sf_lead_id,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/** Claims due rows with a lease: next_attempt_at is pushed out so a crashed worker's rows become claimable again. */
export async function claimPending(db: Db, limit: number, leaseSeconds: number): Promise<ClaimedLead[]> {
  const r = await db.query(
    `update leads_inbox
        set next_attempt_at = now() + make_interval(secs => $2),
            attempts = attempts + 1,
            updated_at = now()
      where id in (
        select id from leads_inbox
         where status = 'pending' and next_attempt_at <= now()
         order by next_attempt_at
         limit $1
         for update skip locked)
      returning id, source, external_lead_id, first_name, last_name, email, phone_e164, state,
                postal_code, campaign, ad_id, attempts, payload`,
    [limit, leaseSeconds],
  );
  return r.rows.map((row) => ({
    id: row.id,
    source: row.source,
    externalLeadId: row.external_lead_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phoneE164: row.phone_e164,
    state: row.state,
    postalCode: row.postal_code,
    campaign: row.campaign,
    adId: row.ad_id,
    attempts: row.attempts,
    consent: (row.payload as LeadPayload).consent,
  }));
}

// Every transition is fenced to the claim that produced it (status still pending and attempts unchanged),
// so a worker whose lease expired cannot overwrite what a later claim already wrote.
// Returns false when the claim is stale and nothing was written.

export async function markSynced(
  db: Db,
  id: string,
  attempts: number,
  salesforceId: string,
  extra: { ownerId?: string; needsReview?: boolean } = {},
): Promise<boolean> {
  const r = await db.query(
    `update leads_inbox
        set status = 'synced', sf_lead_id = $3, last_error = null, updated_at = now(),
            owner_id = coalesce($4, owner_id), needs_review = coalesce($5, needs_review)
      where id = $1 and status = 'pending' and attempts = $2`,
    [id, attempts, salesforceId, extra.ownerId ?? null, extra.needsReview ?? null],
  );
  return r.rowCount === 1;
}

export async function markRetry(
  db: Db,
  id: string,
  attempts: number,
  error: string,
  nextAttemptAt: Date,
): Promise<boolean> {
  const r = await db.query(
    `update leads_inbox set last_error = $3, next_attempt_at = $4, updated_at = now()
      where id = $1 and status = 'pending' and attempts = $2`,
    [id, attempts, error, nextAttemptAt],
  );
  return r.rowCount === 1;
}

export async function markFailed(db: Db, id: string, attempts: number, error: string): Promise<boolean> {
  const r = await db.query(
    `update leads_inbox set status = 'failed', last_error = $3, updated_at = now()
      where id = $1 and status = 'pending' and attempts = $2`,
    [id, attempts, error],
  );
  return r.rowCount === 1;
}
