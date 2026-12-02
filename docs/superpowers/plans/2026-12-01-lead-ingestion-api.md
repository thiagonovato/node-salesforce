# Lead Ingestion API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Node/TypeScript API that receives signed lead webhooks, enforces the TCPA gate, stores leads durably in a Postgres outbox, and drains them through a sync worker into a **stubbed** Salesforce gateway that only logs and returns a fake Id.

**Architecture:** Fastify app built by a factory (`buildApp(deps)`) so tests inject dependencies. Pure modules (schema, phone, TCPA gate, HMAC, backoff) hold the logic; a repository module owns all SQL; the worker claims rows with a lease (`FOR UPDATE SKIP LOCKED`) and calls a `SalesforceGateway` interface. The only implementation today is `StubSalesforceGateway`; the real jsforce one plugs in later without touching the worker.

**Tech Stack:** Node 20+, TypeScript (strict, ESM), Fastify 5, zod, pg (node-postgres), libphonenumber-js, pino (Fastify's logger), vitest, tsx, Docker Compose (Postgres 16).

**Spec:** [`docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md`](../specs/2026-12-01-lead-intake-routing-design.md). Implements §6.2 `POST /webhooks/leads`, `GET /leads/:id`, `GET /health`; §6.3 TCPA gate; §6.4 worker (without dedupe and routing); §6.7 tables `leads_inbox`, `consent_records`, `dnc_numbers`; §7 security.

**Out of scope (this plan):** real Salesforce calls (JWT, jsforce, SOQL dedupe), routing, calls, conversions, reports, Bulk, the SFDX project, CI. The gateway interface is the seam where they plug in.

## Global Constraints

- All code under `api/`. Node ≥ 20, `"type": "module"`, TypeScript `strict: true`. No `any` without a justifying comment.
- Code, comments, docs, commit messages in English. Conventional Commits. No AI attribution lines.
- Every external input validated with zod at the edge. Parameterized SQL only; migrations are plain `.sql` files.
- Webhook HMAC: `X-Signature: sha256=<hex>` of the **raw** body, verified before parsing, constant-time compare.
- Return `202` only after the DB transaction commits. Never call the Salesforce gateway in the request path.
- Never log PII: phone, email, first/last name, IP, user agent, consent text. Log ids only.
- `consent_records` is insert-only (enforced by a DB trigger).
- Salesforce External ID format: `"<source>:<externalLeadId>"`, e.g. `facebook:fb-123456`.
- Worker defaults: poll interval `SYNC_POLL_INTERVAL_MS=2000`, max attempts `SYNC_MAX_ATTEMPTS=8`, claim lease 60 s.

## Review Focus

1. **Same lead posted twice concurrently** (webhook retries race): exactly one `leads_inbox` row; both responses carry the same id. → Task 6 test `concurrent duplicates create one row`.
2. **Worker crashes mid-sync**: a claimed lead must become claimable again after the lease, not be stuck forever. → Task 5 test `claimed row is reclaimable after lease expires`.
3. **Non-US or malformed phone** (`+44…`, `555-1234`, letters): rejected by the gate with `INVALID_PHONE` (422, stored in `consent_records`), not a 500 or a silent accept. → Task 3 tests.
4. **Wrong content type, non-JSON or oversized body**: `400`/`415`/`413`, never `500`, never echoing the body. → Task 6 tests.
5. **Signature header source mismatch** (signed with Google's secret, body says `facebook`): rejected `401`, so one sender cannot inject leads as another. → Task 6 test.

---

### Task 1: Scaffold the API project, config, and local Postgres

**Files:**
- Create: `api/package.json`, `api/tsconfig.json`, `api/vitest.config.ts`, `api/scripts/ensure-env.mjs`, `api/.env.example`
- Create: `docker-compose.yml`, `docker/postgres-init.sql`
- Create: `api/src/config.ts`
- Test: `api/test/config.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: NodeJS.ProcessEnv): Config` where
  `Config = { port: number; logLevel: string; databaseUrl: string; migrationsDir: string; salesforceMode: 'stub'; syncPollIntervalMs: number; syncMaxAttempts: number; webhookSecrets: Record<LeadSource, string[]> }`
  (`migrationsDir` from `MIGRATIONS_DIR`, default `'migrations'`, resolved against `process.cwd()`, which is `api/` locally and `/app` in the container; `salesforceMode` from `SALESFORCE_MODE`, default and only allowed value `'stub'`)
  and `type LeadSource = 'facebook' | 'google' | 'landing_page'` (exported from `api/src/leads/schema.ts` in Task 3; for now define it in `config.ts` and move it in Task 3).
- `webhookSecrets` come from `WEBHOOK_SECRET_FACEBOOK`, `WEBHOOK_SECRET_GOOGLE`, `WEBHOOK_SECRET_LANDING_PAGE`; each may hold comma-separated values (rotation, runbook).

- [ ] **Step 1: Init git and project.** At repo root: `git init`. In `api/`: `npm init -y`, set `"type": "module"`, add deps `fastify zod pg libphonenumber-js` and devDeps `typescript tsx vitest @types/node @types/pg`. Scripts (`npm run dev` is the single command that brings up Postgres in Docker and then the API with hot reload):

```json
{
  "db:up": "docker compose -f ../docker-compose.yml up -d --wait db",
  "db:down": "docker compose -f ../docker-compose.yml down",
  "db:reset": "docker compose -f ../docker-compose.yml down -v",
  "predev": "node scripts/ensure-env.mjs && npm run db:up",
  "dev": "tsx watch --env-file=.env src/main.ts",
  "build": "tsc -p tsconfig.json",
  "start": "node dist/main.js",
  "migrate": "tsx --env-file=.env scripts/migrate.ts",
  "pretest": "npm run db:up",
  "test": "vitest run",
  "typecheck": "tsc --noEmit"
}
```

`--wait` makes `docker compose` block until the `db` healthcheck passes, so the API never starts before Postgres accepts connections. Requires Docker Compose v2.17+ (bundled with current Docker Desktop) and Node ≥ 20.6 (`--env-file`).

`api/scripts/ensure-env.mjs`: if `api/.env` does not exist, copy `api/.env.example` to it and print `created api/.env from .env.example`; otherwise do nothing. So a fresh clone runs with zero manual setup.

`api/.env.example` (values are local-dev defaults only):

```
PORT=3000
LOG_LEVEL=info
DATABASE_URL=postgres://terramark:terramark@localhost:5432/terramark
DATABASE_URL_TEST=postgres://terramark:terramark@localhost:5432/terramark_test
SALESFORCE_MODE=stub
SYNC_POLL_INTERVAL_MS=2000
SYNC_MAX_ATTEMPTS=8
WEBHOOK_SECRET_FACEBOOK=dev-facebook-secret
WEBHOOK_SECRET_GOOGLE=dev-google-secret
WEBHOOK_SECRET_LANDING_PAGE=dev-landing_page-secret

# Salesforce (used from milestone M1b, see docs/salesforce-setup.md)
SF_LOGIN_URL=https://login.salesforce.com
SF_CLIENT_ID=
SF_USERNAME=
SF_PRIVATE_KEY_PATH=~/.terramark/server.key
``` `tsconfig.json`: `target ES2022`, `module`/`moduleResolution` `NodeNext`, `strict`, `rootDir src`, `outDir dist`, `include ["src"]` (tests and scripts run through tsx/vitest, not compiled).
- [ ] **Step 2: Postgres in Docker.** Create `docker/postgres-init.sql` (runs only on first start of an empty volume):

```sql
CREATE DATABASE terramark_test;
```

Create `docker-compose.yml` at repo root (the `api` service is added in Task 8):

```yaml
services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: terramark
      POSTGRES_PASSWORD: terramark
      POSTGRES_DB: terramark
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./docker/postgres-init.sql:/docker-entrypoint-initdb.d/01-init.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U terramark -d terramark"]
      interval: 2s
      timeout: 3s
      retries: 20

volumes:
  pgdata:
```

Verify: from `api/`, `npm run db:up` returns only after `db` is healthy (`docker compose ps` shows `healthy`); `docker compose exec db psql -U terramark -c '\l'` lists `terramark` and `terramark_test`. (If the volume existed before the init file, run `docker compose down -v` once.)
- [ ] **Step 3: Write the failing test** `api/test/config.test.ts`:
  - `parses defaults`: given `{ DATABASE_URL: 'postgres://x', WEBHOOK_SECRET_FACEBOOK: 'a,b' }` → `port === 3000`, `syncPollIntervalMs === 2000`, `syncMaxAttempts === 8`, `webhookSecrets.facebook` deep-equals `['a','b']`, `webhookSecrets.google` deep-equals `[]`.
  - `throws without DATABASE_URL`: `expect(() => loadConfig({})).toThrow(/DATABASE_URL/)`.
  - `rejects unknown SALESFORCE_MODE`: `SALESFORCE_MODE: 'live'` throws `/SALESFORCE_MODE/`.
  - `migrationsDir defaults to cwd/migrations`: equals `path.resolve(process.cwd(), 'migrations')`.
- [ ] **Step 4: Run** `npm test -- config` → FAIL (module not found).
- [ ] **Step 5: Implement `loadConfig`** in `api/src/config.ts` with a zod schema over `process.env`-shaped input (coerce numbers).
- [ ] **Step 6: Run** `npm test -- config` → PASS. `npm run typecheck` → no errors.
- [ ] **Step 7: Commit** `chore(api): scaffold project, config and local postgres`.

### Task 2: Schema migrations and migration runner

**Files:**
- Create: `api/migrations/001_init.sql`, `api/migrations/002_seed_dnc.sql`
- Create: `api/src/db/pool.ts`, `api/src/db/migrate.ts`, `api/scripts/migrate.ts`
- Create: `api/test/helpers/db.ts`
- Test: `api/test/db/migrate.test.ts`

**Interfaces:**
- Produces: `createPool(databaseUrl: string): pg.Pool`; `runMigrations(pool: pg.Pool, dir: string): Promise<string[]>` (returns filenames applied this run);
  test helper `getTestPool(): pg.Pool` (uses `DATABASE_URL_TEST`, default `postgres://terramark:terramark@localhost:5432/terramark_test`, runs migrations once) and `resetDb(pool): Promise<void>` (truncates `leads_inbox`, `consent_records`; keeps seeds).

`001_init.sql` (exact columns; the spec's §6.7 tables for this scope):
- `leads_inbox`: `id uuid PK default gen_random_uuid()`, `source text not null`, `external_lead_id text not null`, `payload jsonb not null`, `first_name text`, `last_name text`, `email text`, `phone_e164 text not null`, `state text`, `postal_code text`, `campaign text`, `ad_id text`, `status text not null default 'pending' check (status in ('pending','synced','failed'))`, `attempts int not null default 0`, `next_attempt_at timestamptz not null default now()`, `last_error text`, `sf_lead_id text`, `needs_review boolean not null default false`, `created_at`/`updated_at timestamptz not null default now()`, `unique (source, external_lead_id)`; index on `(status, next_attempt_at)`.
- `consent_records`: `id uuid PK`, `lead_id uuid null references leads_inbox(id)`, `source`, `external_lead_id`, `phone_e164 text null`, `consent_given boolean`, `consent_text`, `consent_timestamp timestamptz`, `ip`, `user_agent`, `page_url`, `certificate_url`, `decision text not null check (decision in ('accepted','rejected'))`, `reason text`, `created_at`. Trigger `consent_records_insert_only` raising an exception on `UPDATE` or `DELETE`.
- `dnc_numbers`: `phone_e164 text PK`, `added_at timestamptz default now()`.
- Runner table `schema_migrations(filename text PK, applied_at timestamptz)`.

`002_seed_dnc.sql`: insert `+19415550000` and `+19415550001` (on conflict do nothing).

- [ ] **Step 1: Write the failing tests** `api/test/db/migrate.test.ts`:
  - `applies migrations once`: second `runMigrations` call returns `[]`.
  - `tables exist`: `select to_regclass('leads_inbox')` etc. not null.
  - `consent_records is insert-only`: insert a row, then `update consent_records set reason = 'x'` rejects with `/insert-only/`; `delete` rejects too.
  - `dnc seed present`: `select count(*) from dnc_numbers` ≥ 2.
- [ ] **Step 2: Run** `docker compose up -d db && npm test -- migrate` → FAIL.
- [ ] **Step 3: Implement** SQL files, `createPool`, `runMigrations` (read dir sorted, skip applied, each file in its own transaction), `scripts/migrate.ts` (loads config, runs, logs filenames).
- [ ] **Step 4: Run** `npm test -- migrate` → PASS; `npm run migrate` against dev DB prints the two files, second run prints nothing.
- [ ] **Step 5: Commit** `feat(api): add schema migrations and runner`.

### Task 3: Lead payload schema and phone normalization

**Files:**
- Create: `api/src/leads/schema.ts`, `api/src/leads/phone.ts`
- Test: `api/test/leads/schema.test.ts`, `api/test/leads/phone.test.ts`

**Interfaces:**
- Produces: `LeadSource` (moved here from config), `leadPayloadSchema` (zod), `type LeadPayload = z.infer<typeof leadPayloadSchema>`; `normalizeUsPhone(raw: string): string | null` (E.164 or null); `toSalesforceExternalId(source: LeadSource, externalLeadId: string): string`.

Schema (spec §6.2): `source` enum; `externalLeadId` string 1–100; `firstName`, `lastName` string 1–80; `email` optional valid email; `phone` string 1–40 (**not** normalized here, the gate decides); `state` optional 2 uppercase letters; `postalCode`, `campaign`, `adId` optional strings ≤ 100; `consent` object **optional, all its fields optional** (`given` boolean, `text` ≤ 5000, `timestamp` ISO datetime, `ip` IP string, `userAgent` ≤ 1000, `pageUrl` URL, `certificateUrl` URL). Missing consent must reach the gate and become a stored `422`, not a `400`. Unknown keys stripped.

- [ ] **Step 1: Write the failing tests.**
  - phone: `'(941) 555-1234'` → `'+19415551234'`; `'+1 941 555 1234'` → `'+19415551234'`; `'+44 20 7946 0958'` → `null`; `'555-1234'` → `null`; `'abc'` → `null`.
  - schema: valid fixture (spec §6.2 example) parses; missing `consent` parses; `consent.timestamp: 'yesterday'` fails; `source: 'tiktok'` fails; `email: 'nope'` fails; extra key `ssn` is stripped from output.
  - `toSalesforceExternalId('facebook','fb-123456') === 'facebook:fb-123456'`.
  - Put the valid fixture in `api/test/fixtures/lead.ts` as `validLead(): LeadPayload` (fresh object per call) for later tasks.
- [ ] **Step 2: Run** `npm test -- leads` → FAIL.
- [ ] **Step 3: Implement.** Phone: `parsePhoneNumberFromString(raw, 'US')`, accept only `country === 'US'` and `isValid()`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): lead payload schema and US phone normalization`.

### Task 4: TCPA gate and HMAC verification (pure logic)

**Files:**
- Create: `api/src/leads/tcpaGate.ts`, `api/src/http/hmac.ts`
- Test: `api/test/leads/tcpaGate.test.ts`, `api/test/http/hmac.test.ts`

**Interfaces:**
- Produces:
  - `type RejectionReason = 'CONSENT_MISSING' | 'CONSENT_INCOMPLETE' | 'INVALID_PHONE' | 'ON_DNC'`
  - `type GateResult = { accepted: true; phoneE164: string } | { accepted: false; reason: RejectionReason; phoneE164: string | null }`
  - `evaluateTcpa(lead: LeadPayload, isOnDnc: (phoneE164: string) => Promise<boolean>): Promise<GateResult>`
  - `verifySignature(rawBody: Buffer, header: string | undefined, secrets: string[]): boolean`
  - `sign(rawBody: Buffer | string, secret: string): string` (returns `sha256=<hex>`, used by tests and the demo script)

Rules in order (spec §6.3), first failure wins: no `consent` or `consent.given !== true` → `CONSENT_MISSING`; any of `text`, `timestamp`, `ip`, `pageUrl` missing → `CONSENT_INCOMPLETE`; `normalizeUsPhone` null → `INVALID_PHONE`; `isOnDnc` true → `ON_DNC`.

- [ ] **Step 1: Write the failing tests.**
  - gate: valid lead → `{accepted: true, phoneE164: '+19415551234'}`; no consent → `CONSENT_MISSING`; `given: false` → `CONSENT_MISSING`; missing `ip` → `CONSENT_INCOMPLETE`; phone `+442079460958` → `INVALID_PHONE`; DNC stub returning true → `ON_DNC`; order check: no consent **and** bad phone → `CONSENT_MISSING`; `isOnDnc` not called when phone invalid.
  - hmac: `verifySignature(body, sign(body,'s1'), ['s1'])` true; rotation `['old','s1']` true; wrong secret false; header `undefined` false; header without `sha256=` prefix false; header of different length false (no throw).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** HMAC with `crypto.createHmac('sha256')`, compare via `timingSafeEqual` after a length check.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): TCPA gate and webhook signature verification`.

### Task 5: Lead repository (all SQL)

**Files:**
- Create: `api/src/leads/repository.ts`
- Test: `api/test/leads/repository.test.ts`

**Interfaces:**
- Consumes: `createPool`, test helpers (Task 2); `LeadPayload`, `GateResult` (Tasks 3–4).
- Produces (all take `db: pg.Pool | pg.PoolClient` first):
  - `isOnDnc(db, phoneE164: string): Promise<boolean>`
  - `acceptLead(pool, lead: LeadPayload, phoneE164: string): Promise<{ id: string; created: boolean; status: LeadStatus }>`: one transaction: `insert … on conflict (source, external_lead_id) do nothing returning id`; if no row returned, select the existing row (`created: false`). On `created: true`, also insert the `accepted` consent record linked by `lead_id`.
  - `recordRejection(db, lead: LeadPayload, result: Extract<GateResult, {accepted:false}>): Promise<void>`
  - `getLead(db, id: string): Promise<LeadView | null>` where `LeadView = { id; status: LeadStatus; attempts: number; lastError: string | null; salesforceId: string | null; createdAt: string }`; returns `null` for a non-UUID id (no SQL error).
  - `claimPending(db, limit: number, leaseSeconds: number): Promise<ClaimedLead[]>`: single statement `update leads_inbox set next_attempt_at = now() + lease, attempts = attempts + 1, updated_at = now() where id in (select id … where status = 'pending' and next_attempt_at <= now() order by next_attempt_at limit $1 for update skip locked) returning …`. `ClaimedLead = { id; source: LeadSource; externalLeadId; firstName; lastName; email: string | null; phoneE164; state; postalCode; campaign; adId; attempts: number; consent: LeadPayload['consent'] }` (consent read from `payload`).
  - `markSynced(db, id, salesforceId: string)`, `markRetry(db, id, error: string, nextAttemptAt: Date)`, `markFailed(db, id, error: string)`.
  - `type LeadStatus = 'pending' | 'synced' | 'failed'`.

- [ ] **Step 1: Write the failing tests** (real `terramark_test` DB, `resetDb` in `beforeEach`):
  - `acceptLead creates row and accepted consent record` (one row in each, `consent_records.lead_id` = id).
  - `acceptLead is idempotent`: second call returns same id, `created: false`, still one row and one consent record.
  - `recordRejection stores reason and no lead`: `ON_DNC` row, `leads_inbox` empty.
  - `claimPending claims due rows and increments attempts`.
  - `claimed row is not reclaimed during lease` (second `claimPending` returns `[]`).
  - `claimed row is reclaimable after lease expires` (set `next_attempt_at = now() - interval '1 second'`, claim again → returned, `attempts === 2`).
  - `parallel claims never return the same row`: 10 pending rows, `Promise.all` of 3 `claimPending(db, 5, 60)` → union has no duplicate ids.
  - `markSynced/markRetry/markFailed update status, error, sf id`.
  - `getLead returns null for unknown and non-uuid ids`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Map snake_case rows to the camelCase types in one place.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(api): lead repository with outbox claim lease`.

### Task 6: HTTP app: webhook, status and health routes

**Files:**
- Create: `api/src/app.ts`, `api/src/http/leadsRoutes.ts`, `api/src/http/healthRoutes.ts`, `api/src/logger.ts`
- Test: `api/test/http/leads.test.ts`, `api/test/http/health.test.ts`, `api/test/logger.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces: `buildApp(deps: AppDeps): FastifyInstance` with `AppDeps = { pool: pg.Pool; config: Config; salesforceMode: string; logger?: FastifyServerOptions['logger'] }`; `loggerOptions(level: string)` returning pino options with `redact` paths covering `*.phone`, `*.phoneE164`, `*.email`, `*.firstName`, `*.lastName`, `*.ip`, `*.userAgent`, `*.consent`, `req.headers["x-signature"]` (censor `[Redacted]`).

Behavior (spec §6.2, with one plan decision):
- **Plan decision:** the sender identifies itself with header `X-Source` (`facebook|google|landing_page`), because the secret must be chosen **before** the body is parsed. Unknown/missing `X-Source` → `401`. After parsing, `body.source !== X-Source` → `401`.
- JSON parser registered with `parseAs: 'buffer'` so the raw body is available; `bodyLimit` 64 KB.
- `POST /webhooks/leads`: verify HMAC → parse JSON (bad JSON → `400 { error: 'INVALID_JSON' }`) → zod (fail → `400 { error: 'INVALID_PAYLOAD', fields: string[] }`, field **paths only**, no values) → `evaluateTcpa` → rejected: `recordRejection`, `422 { error: 'REJECTED', reason }` → accepted: `acceptLead` → `202 { id, status }` when created, `200 { id, status }` when duplicate.
- Non-JSON content type → `415`; body over limit → `413` (Fastify defaults; assert them).
- `GET /leads/:id` → `200 LeadView` or `404 { error: 'NOT_FOUND' }`.
- `GET /health` → `200 { status: 'ok', db: 'ok', salesforce: { mode: salesforceMode } }`; DB query failure → `503 { status: 'degraded', db: 'error', … }`.

- [ ] **Step 1: Write the failing tests** with `app.inject` and the real test DB. Helper `post(app, body, { source?, secret?, contentType? })` signs with `sign()`.
  - `202 for a valid signed lead` and `GET /leads/:id` shows `status: 'pending'`.
  - `200 with same id for duplicate`.
  - `concurrent duplicates create one row` (`Promise.all` of 2 identical posts → same id, one row).
  - `401 for bad signature`, `401 for missing X-Source`, `401 when body.source differs from X-Source`.
  - `400 INVALID_JSON`; `400 INVALID_PAYLOAD` with `fields` containing `'email'` and response text not containing the submitted email.
  - `415 for text/plain`; `413 for 100 KB body`.
  - `422 CONSENT_MISSING stored`: one `consent_records` row with `decision='rejected'`, no `leads_inbox` row.
  - `422 ON_DNC` for `+19415550000`.
  - `404 for unknown lead id` and for `/leads/not-a-uuid`.
  - health: `200` with `salesforce.mode === 'stub'`; with a pool whose `query` rejects → `503`.
  - logger: pino writing to an in-memory stream, `log.info({ lead: { phone: '+19415551234', email: 'a@b.co' } })` → output contains `[Redacted]` and not the phone or email.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `buildApp`, routes, `loggerOptions`.
- [ ] **Step 4: Run** `npm test` → all PASS; `npm run typecheck` clean.
- [ ] **Step 5: Commit** `feat(api): lead webhook, status and health endpoints`.

### Task 7: Salesforce gateway port, stub, and sync worker

**Files:**
- Create: `api/src/salesforce/gateway.ts`, `api/src/salesforce/stubGateway.ts`
- Create: `api/src/sync/backoff.ts`, `api/src/sync/worker.ts`
- Test: `api/test/salesforce/stubGateway.test.ts`, `api/test/sync/backoff.test.ts`, `api/test/sync/worker.test.ts`

**Interfaces:**
- Consumes: `ClaimedLead`, `claimPending`, `markSynced`, `markRetry`, `markFailed` (Task 5); `toSalesforceExternalId` (Task 3).
- Produces:
  - `interface SalesforceGateway { readonly mode: string; upsertLead(lead: SalesforceLeadInput): Promise<{ salesforceId: string; created: boolean }> }`
  - `SalesforceLeadInput = { externalId: string; firstName; lastName; email: string | null; phone: string; state: string | null; postalCode: string | null; leadSource: LeadSource; campaignDetail: string | null; tcpaConsent: true; consentTimestamp: string; consentText: string; consentProofUrl: string | null }`. This mirrors the Lead fields in spec §6.6 so the real gateway is a field mapping.
  - `toSalesforceLeadInput(lead: ClaimedLead): SalesforceLeadInput` (in `gateway.ts`; `consentProofUrl` = `certificateUrl ?? pageUrl`). If `consent.timestamp` or `consent.text` is missing (cannot happen after the gate, but the type allows it) throw `new SalesforceError('consent missing on accepted lead', false)` so the lead fails loudly instead of syncing without proof.
  - `class SalesforceError extends Error { constructor(message: string, readonly retryable: boolean) }`
  - `class StubSalesforceGateway implements SalesforceGateway`: `mode = 'stub'`; `constructor(log: { info(obj: object, msg: string): void })`; `upsertLead` logs `{ externalId }` with message `salesforce.stub.upsertLead` (no other fields; PII rule) and returns `{ salesforceId: '00Q' + sha1(externalId).hex.slice(0, 15).toUpperCase(), created: true }` (deterministic, 18 chars like a real Id).
  - `computeBackoffMs(attempt: number, random?: () => number): number`: full jitter, `base = 1000`, `cap = 300000`: `Math.floor(random() * Math.min(cap, base * 2 ** (attempt - 1)))`.
  - `processBatch(deps: WorkerDeps): Promise<{ synced: number; retried: number; failed: number }>` with `WorkerDeps = { pool; gateway: SalesforceGateway; maxAttempts: number; batchSize?: number (default 10); leaseSeconds?: number (default 60); now?: () => Date; random?: () => number; log }`.
  - `startWorker(deps: WorkerDeps, intervalMs: number): { stop(): Promise<void> }`: runs `processBatch` on an interval, never overlapping, logs and swallows batch-level errors, `stop` waits for the in-flight batch.

Per lead: success → `markSynced`; `SalesforceError` retryable or any non-`SalesforceError` (network) and `attempts < maxAttempts` → `markRetry(now + computeBackoffMs(attempts))`; `SalesforceError` non-retryable, or `attempts >= maxAttempts` → `markFailed`. Errors stored as `error.message` only.

- [ ] **Step 1: Write the failing tests.**
  - stub: returns 18-char id starting `00Q`, same id for same externalId; logged object has only `externalId`.
  - `toSalesforceLeadInput` maps a claimed lead built from `validLead()`: `externalId === 'facebook:fb-123456'`, `consentProofUrl` = certificate URL.
  - backoff: `random = () => 0.999999` → attempt 1 < 1000, attempt 3 < 4000, attempt 20 ≤ 300000; `random = () => 0` → 0.
  - worker (real DB, fake gateways via `vi.fn`):
    - `syncs pending lead with stub`: after `processBatch`, `getLead` → `status 'synced'`, `salesforceId` starts with `00Q`.
    - `retryable error schedules retry`: status `pending`, `attempts 1`, `next_attempt_at > now`, `lastError` set.
    - `non-retryable error fails immediately`.
    - `fails after maxAttempts`: `maxAttempts: 1` + retryable error → `failed`.
    - `one failing lead does not block others`: 2 leads, gateway fails only the first → second `synced`.
    - `startWorker stop waits for in-flight batch` (gateway resolves after a delay; `await stop()` then status is `synced`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` → all PASS.
- [ ] **Step 5: Commit** `feat(api): salesforce gateway port, logging stub and sync worker`.

### Task 8: Entry point, one-command dev startup, Docker image, demo script, docs

**Files:**
- Create: `api/src/main.ts`, `api/scripts/send-lead.ts`, `api/Dockerfile`, `api/.dockerignore`
- Modify: `docker-compose.yml` (add `api` service), `AGENTS.md` (Commands section), `README.md` (Getting started, roadmap), `docs/demo.md` (steps 1–5)

**Interfaces:**
- Consumes: everything above.
- `main.ts`: `loadConfig(process.env)` → pool → `runMigrations(pool, config.migrationsDir)` (so the container migrates itself on start; idempotent) → `buildApp` → listen on `0.0.0.0:${config.port}` (required inside Docker) → `startWorker(new StubSalesforceGateway(app.log), …)`; on `SIGINT`/`SIGTERM`: stop worker, close app, end pool.
- **Dev webhook secrets:** compose sets `WEBHOOK_SECRET_<SOURCE>` to `dev-<source>-secret` unless overridden in the shell or `.env`; `send-lead.ts` uses the same default when the env var is empty. Local only; never used outside a laptop.
- `scripts/send-lead.ts`: `tsx scripts/send-lead.ts [--no-consent|--dnc|--dup]` builds the fixture lead (random `externalLeadId` unless `--dup`), signs it with `WEBHOOK_SECRET_FACEBOOK`, POSTs to `http://localhost:${PORT}/webhooks/leads`, prints status and body. Add npm script `send-lead`.

- [ ] **Step 1: Implement** `main.ts` and `send-lead.ts`.
- [ ] **Step 2: Docker image.** `api/Dockerfile`:

```dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
```

`api/.dockerignore`:

```
node_modules
dist
coverage
test
scripts
.env
*.log
```

Add the `api` service to `docker-compose.yml` (under `services:`, next to `db`):

```yaml
  api:
    build: ./api
    environment:
      PORT: "3000"
      LOG_LEVEL: ${LOG_LEVEL:-info}
      DATABASE_URL: postgres://terramark:terramark@db:5432/terramark
      SALESFORCE_MODE: stub
      SYNC_POLL_INTERVAL_MS: ${SYNC_POLL_INTERVAL_MS:-2000}
      SYNC_MAX_ATTEMPTS: ${SYNC_MAX_ATTEMPTS:-8}
      WEBHOOK_SECRET_FACEBOOK: ${WEBHOOK_SECRET_FACEBOOK:-dev-facebook-secret}
      WEBHOOK_SECRET_GOOGLE: ${WEBHOOK_SECRET_GOOGLE:-dev-google-secret}
      WEBHOOK_SECRET_LANDING_PAGE: ${WEBHOOK_SECRET_LANDING_PAGE:-dev-landing_page-secret}
    ports:
      - "3000:3000"
    depends_on:
      db:
        condition: service_healthy
    restart: unless-stopped
```

- [ ] **Step 3: One-command dev verification (primary workflow).**
  Run: `cd api && npm install && npm run dev` on a fresh clone (no `api/.env`, Postgres not running).
  Expected: `created api/.env from .env.example`, Docker starts `db` and waits until healthy, then the API logs the applied migrations (first run) and `Server listening at http://0.0.0.0:3000`. Editing a file under `src/` restarts the API. `curl localhost:3000/health` → `200` with `"db":"ok"` and `"salesforce":{"mode":"stub"}`. `npm run db:down` stops Postgres; `npm run db:reset` also wipes the data.
- [ ] **Step 4: Manual flow verification** (`npm run dev` running).
  Run in another shell: `cd api && npm run send-lead`.
  Expected: `202 {"id":"…","status":"pending"}`; within ~2 s the API terminal shows `salesforce.stub.upsertLead` with only `externalId`; `curl localhost:3000/leads/<id>` shows `"status":"synced"` and a `00Q…` id. `npm run send-lead -- --no-consent` → `422 CONSENT_MISSING`; `--dnc` → `422 ON_DNC`; `--dup` twice → second is `200` with same id. `curl localhost:3000/health` → `salesforce.mode: "stub"`.
- [ ] **Step 5: Update docs.** README "Getting started" leads with `cd api && npm install && npm run dev` and mentions `docker compose up --build` (full stack in containers, same image used for deploy) as the alternative; AGENTS.md commands reflect real scripts (drop `lint` and `sync:bulk` until they exist); README roadmap marks "M1 (stubbed Salesforce)" in progress; demo.md steps 1–5 use `npm run send-lead`.
- [ ] **Step 6: Final check.** From a clean state (`npm run db:reset`, delete `api/.env`): `npm run dev` works; `docker compose up --build` from the repo root also serves `/health` (stop the dev API first, both use port 3000); `npm test` all PASS, `npm run typecheck` clean, `git status` shows no `.env` or key files.
- [ ] **Step 7: Commit** `feat(api): dockerized service with stub salesforce and demo script`.

---

## Next plan (not in this one)

Replace `StubSalesforceGateway` with `JsforceSalesforceGateway` (JWT Bearer, SOQL dedupe per spec §6.4, upsert by `External_Id__c`, error mapping to `SalesforceError.retryable`), add routing, and switch `SALESFORCE_MODE=live`. The worker, repository and routes stay unchanged.
