# Real Salesforce Gateway (M1b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In `SALESFORCE_MODE=live`, the sync worker dedupes each lead against Salesforce, routes new ones to a sales rep, and creates or updates the Lead through the real REST API.

**Architecture:** `SalesforceClient` (the only `jsforce` importer) gains Lead operations. A new `LiveSalesforceGateway` implements the existing `SalesforceGateway` port using the client plus a `pickOwner` callback backed by a Postgres `routing_rules` table. The worker stays nearly unchanged: the gateway result can now carry `ownerId` and `needsReview`, which `markSynced` stores.

**Tech Stack:** Node 20 / TypeScript ESM, `jsforce` (via the client module), Postgres 16, vitest, `nock`.

**Spec:** `docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md` (§6.4, §6.5, §6.7, §8). Earlier plans: `2026-12-01-lead-ingestion-api.md`, `2026-12-02-salesforce-foundation.md`. ADR 0005 explains `Do_Not_Call__c`.

## Global Constraints

- `jsforce` imported only in `api/src/salesforce/client.ts`. Salesforce calls only from the worker path, never in a request handler.
- Never log or put in error messages: phone, email, names, IP, consent text, tokens. `SalesforceError` messages carry Salesforce `errorCode`s only.
- Dedupe SOQL (spec §6.4): `... FROM Lead WHERE IsConverted = false AND (Phone = :p OR Email = :e)`, plus a lookup by `External_Id__c`. Routing targets are **Users only, never Queues**.
- `Do_Not_Call__c` is **never cleared automatically**; if it is true on an existing Lead the inbox row gets `needs_review = true` (spec §6.4, ADR 0005).
- Retry policy is the worker's: `retryable=true` for 5xx, network, `REQUEST_LIMIT_EXCEEDED`, `UNABLE_TO_LOCK_ROW`; validation errors are `retryable=false`.
- Integration user keeps only `Integration_API`; do not widen it. Ask the user before `sf data delete`, `sf project deploy start`, or anything that changes the org.
- API runs on Node 20 (`nvm use 20.19.4`); `sf` runs on Node 22. `nock` stays at v14.
- Conventional Commits, English, no AI attribution. TDD. No PII in new log lines.
- Update spec/README/`docs/demo.md` when behavior changes; ADR for the dedupe-then-write decision.

## Review Focus

1. Phone or email containing `'`, `\` or SOQL keywords: the dedupe query must stay valid and must not match other records.
2. Two inbox rows for the same person with different `externalLeadId`: the second never creates a second Lead; it links to the first and only updates `Campaign_Detail__c` and consent fields.
3. Existing Lead with `Do_Not_Call__c = true` receives a new consented form: flag stays true, inbox row gets `needs_review = true`.
4. Crash between Lead creation and `markSynced`: the retry finds the Lead by `External_Id__c` and updates it; a `DUPLICATE_VALUE` race is retryable, never a second Lead.
5. No routing rule, or a rule with zero owners: the lead fails non-retryably with an explicit reason; it is never created unowned.
6. Two workers routing leads for the same state at once: round-robin alternates owners, none skipped, no error.

---

## File Structure

```
api/migrations/003_routing.sql                     (create)
api/src/routing/router.ts                          (create)  pickOwner, setDefaultRule
api/scripts/seed-routing.ts                        (create)  + "seed:routing" in package.json
api/src/salesforce/client.ts                       (modify)  findLead, createLead, updateLead
api/src/salesforce/gateway.ts                      (modify)  result type
api/src/salesforce/liveGateway.ts                  (create)
api/src/leads/repository.ts, api/src/sync/worker.ts (modify) ownerId, needsReview
api/src/main.ts                                    (modify)  gateway factory
api/test/...                                       (one test file per module above)
docs/adr/0006-dedupe-then-write.md, docs/demo.md, README.md, spec (modify)
```

### Task 1: Routing rules and round-robin

**Files:**
- Create: `api/migrations/003_routing.sql`, `api/src/routing/router.ts`, `api/scripts/seed-routing.ts`
- Modify: `api/package.json` (`"seed:routing": "tsx --env-file=.env scripts/seed-routing.ts"`)
- Test: `api/test/routing/router.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface RoutingKey { state: string | null; source: string }
  export async function pickOwner(db: Db, key: RoutingKey): Promise<string | null>;
  export async function setDefaultRule(db: Db, ownerIds: string[]): Promise<void>;
  ```
  Migration: `routing_rules(id bigserial pk, state text, source text, owner_ids text[] not null check (cardinality(owner_ids) > 0), rr_counter bigint not null default 0, unique nulls not distinct (state, source))`; plus `alter table leads_inbox add column owner_id text`. `pickOwner` tries, in order, the rule with `state = key.state` and `source is null`, then `source = key.source` and `state is null`, then both null; returns `null` when none matches. Round-robin must be one atomic `update ... set rr_counter = rr_counter + 1 ... returning owner_ids[(rr_counter % cardinality(owner_ids)) + 1]`. `setDefaultRule` upserts the both-null rule and resets the counter.

- [ ] **Step 1: Write failing tests** (real Postgres via `test/helpers/db.ts`): state rule beats source rule beats default; no rule returns `null`; three calls on a two-owner rule return `A, B, A`; 20 parallel `Promise.all` picks on a two-owner rule split exactly 10/10; `setDefaultRule([])` throws; `setDefaultRule` twice leaves one default row.
- [ ] **Step 2: Run** `cd api && npx vitest run test/routing/router.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the migration, `router.ts` and the thin seed script (reads `ROUTING_OWNER_IDS`, comma separated, fails with a clear message when empty).
- [ ] **Step 4: Run** the file and the full suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): routing rules with atomic round-robin`

### Task 2: Client Lead operations

**Files:**
- Modify: `api/src/salesforce/client.ts`
- Test: `api/test/salesforce/clientLeads.test.ts`

**Interfaces:**
- Consumes: the existing `createSalesforceClient`, session and re-auth logic (one re-auth on `INVALID_SESSION_ID`).
- Produces (added to `SalesforceClient`):
  ```ts
  export interface SalesforceLeadRecord { id: string; ownerId: string; externalId: string | null; doNotCall: boolean }
  findLead(q: { externalId: string; phone: string; email: string | null }): Promise<SalesforceLeadRecord | null>;
  createLead(fields: Record<string, unknown>): Promise<string>;           // returns the new Id
  updateLead(id: string, fields: Record<string, unknown>): Promise<void>;
  ```
  `findLead` runs one SOQL `SELECT Id, OwnerId, External_Id__c, Do_Not_Call__c FROM Lead WHERE External_Id__c = '<e>' OR (IsConverted = false AND (Phone = '<p>' OR Email = '<m>')) ORDER BY CreatedDate ASC LIMIT 5` (email clause omitted when null) and returns the row whose `External_Id__c` equals `externalId` if any, else the oldest. Literals are escaped (`\` then `'`). Error mapping in a single function: `REQUEST_LIMIT_EXCEEDED`, `UNABLE_TO_LOCK_ROW`, `DUPLICATE_VALUE` on create, 5xx and network are `retryable=true`; everything else `false`; message is `salesforce request failed: <errorCode>` only.

- [ ] **Step 1: Write failing tests** with `nock`: `findLead` sends the expected SOQL (decoded `q` parameter) and prefers the `External_Id__c` match over an older phone match; an email of `o'brien@x.test` and a phone with a backslash are escaped in the query; `createLead` POSTs `/sobjects/Lead` and returns the `id`; `updateLead` PATCHes `/sobjects/Lead/<id>` (204); `REQUEST_LIMIT_EXCEEDED` (403) is retryable; `REQUIRED_FIELD_MISSING` (400) is not; `DUPLICATE_VALUE` on create is retryable; a 401 `INVALID_SESSION_ID` re-authenticates once (reuse the existing pattern); error messages never contain the phone or email.
- [ ] **Step 2: Run** `npx vitest run test/salesforce/clientLeads.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the three methods and the error mapper in `client.ts`, reusing the current `withSession` retry path (extract it if the current code inlines it).
- [ ] **Step 4: Run** the file, `npm run typecheck`, and the full suite. Expected: PASS, clean.
- [ ] **Step 5: Commit** `feat(api): salesforce client lead lookup, create and update`

### Task 3: Gateway result and worker plumbing

**Files:**
- Modify: `api/src/salesforce/gateway.ts`, `api/src/leads/repository.ts` (`markSynced`), `api/src/sync/worker.ts`
- Test: `api/test/sync/worker.test.ts`, `api/test/leads/repository.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // gateway.ts
  upsertLead(lead: SalesforceLeadInput): Promise<{ salesforceId: string; created: boolean; ownerId?: string; needsReview?: boolean }>;
  // repository.ts
  markSynced(db: Db, id: string, attempts: number, salesforceId: string, extra?: { ownerId?: string; needsReview?: boolean }): Promise<boolean>;
  ```
  `markSynced` additionally sets `owner_id` and `needs_review` when given; without `extra` behavior is unchanged. `SalesforceLeadInput` gains `state: string | null` already present; no new fields.

- [ ] **Step 1: Write failing tests:** repository: `markSynced` with `{ ownerId: '005X', needsReview: true }` stores both; without `extra` leaves `needs_review = false`. Worker: a gateway returning `needsReview: true` and `ownerId` results in those values on the row; a gateway throwing `SalesforceError('no routing rule', false)` ends in `failed` with that message and zero retries.
- [ ] **Step 2: Run** the two test files. Expected: new tests FAIL.
- [ ] **Step 3: Implement** the type change, the `markSynced` signature and the worker pass-through.
- [ ] **Step 4: Run** the full suite and typecheck. Expected: PASS (the stub gateway still type-checks).
- [ ] **Step 5: Commit** `feat(api): carry owner and needs_review through the sync result`

### Task 4: LiveSalesforceGateway

**Files:**
- Create: `api/src/salesforce/liveGateway.ts`
- Test: `api/test/salesforce/liveGateway.test.ts`

**Interfaces:**
- Consumes: `SalesforceClient` (Task 2), `pickOwner` shape from Task 1.
- Produces:
  ```ts
  export class LiveSalesforceGateway implements SalesforceGateway {
    readonly mode = 'live';
    constructor(
      client: Pick<SalesforceClient, 'findLead' | 'createLead' | 'updateLead'>,
      pickOwner: (lead: SalesforceLeadInput) => Promise<string | null>,
      log: { info(obj: object, msg: string): void },
    );
  }
  ```
  `upsertLead` rules: (1) `findLead` by external id, phone, email. (2) Not found: `pickOwner`; `null` throws `SalesforceError('no routing rule', false)`; otherwise `createLead` with all mapped fields (`External_Id__c`, names, `Company = 'Unknown'`, `Email`, `Phone`, `State`, `PostalCode`, `LeadSource`, `Campaign_Detail__c`, `TCPA_Consent__c = true`, `Consent_Timestamp__c`, `Consent_Text__c`, `Consent_Proof_Url__c`, `OwnerId`) and return `{ salesforceId, created: true, ownerId }`. (3) Found with the same `External_Id__c` (a retry): `updateLead` with the same fields minus `OwnerId` and `Do_Not_Call__c`; `created: false`. (4) Found with a different `External_Id__c`: `updateLead` with only `Campaign_Detail__c` and the four consent fields; `created: false`; keep the existing external id and `LeadSource`. (5) In cases 3 and 4, `doNotCall = true` on the found record returns `needsReview: true` and never writes `Do_Not_Call__c`. Logs carry the Salesforce Id and a case label only.

- [ ] **Step 1: Write failing tests** with a fake client (plain object, not `nock`): each of the five rules above, including that case 4 sends exactly those five fields and that `Do_Not_Call__c` never appears in any update payload; `pickOwner` is not called when a Lead was found; a `DUPLICATE_VALUE` error from `createLead` propagates unchanged (it is retryable, the worker retries and finds the Lead by external id).
- [ ] **Step 2: Run** `npx vitest run test/salesforce/liveGateway.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `LiveSalesforceGateway`.
- [ ] **Step 4: Run** the file and the full suite. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): live salesforce gateway with dedupe and routing`

### Task 5: Wiring, docs and ADR

**Files:**
- Modify: `api/src/main.ts`, `README.md`, `docs/demo.md`, spec §6.4 (note: dedupe-then-write), `docs/runbook.md` (replaying a `failed` lead)
- Create: `docs/adr/0006-dedupe-then-write.md`
- Test: `api/test/salesforce/createGateway.test.ts`

**Interfaces:**
- Produces: `export function createGateway(config: Config, deps: { client: SalesforceClient | null; pool: pg.Pool; log: Logger }): SalesforceGateway` in `api/src/salesforce/createGateway.ts`: stub when `config.salesforceMode === 'stub'`, `LiveSalesforceGateway` (with `pickOwner` bound to `pickOwner(pool, { state, source })`) when `live`; `live` without a client throws.

- [ ] **Step 1: Write failing tests:** stub config yields `mode === 'stub'`; live config with a client yields `mode === 'live'`; live without a client throws.
- [ ] **Step 2: Run** `npx vitest run test/salesforce/createGateway.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `createGateway`, use it in `main.ts` in place of the hard-coded stub, write the ADR (REST upsert returns 204 with no Id for existing records and cannot express "update only some fields on a different external id", so we look up first, then create or update), and update README roadmap (M1b ✅ after Task 6), `docs/demo.md` and the runbook.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: all green.
- [ ] **Step 5: Commit** `feat(api): use the live gateway in live mode; ADR 0006`

### Task 6: Sales rep user, routing seed, live check (human checkpoint)

- [ ] **Step 1: User** creates a second human user in `terramark-dev` (license **Salesforce**, profile **Standard User**, e.g. `rep.terramark.thiago@agentforce.com`) and assigns `Lead_Consent_Admin`. Needs a free full license (the org has 2: admin + this rep).
- [ ] **Step 2: Claude** lists user Ids read-only: `sf data query --target-org terramark-dev --query "SELECT Id, Name FROM User WHERE IsActive = true AND Profile.Name IN ('System Administrator','Standard User')"` and shows them; **user** puts the two Ids in `api/.env` as `ROUTING_OWNER_IDS=<id1>,<id2>` and runs `cd api && npm run seed:routing`.
- [ ] **Step 3: User** runs `SALESFORCE_MODE=live npm run dev`; in another terminal `npm run send-lead` twice (random ids). Expected: both reach `status=synced` (`GET /leads/:id`), two Leads exist in Salesforce owned by different users, each with a "Call new lead within 5 minutes" Task for its owner. Check read-only: `sf data query --target-org terramark-dev --query "SELECT Id, OwnerId, External_Id__c FROM Lead WHERE LastName = 'Doe'"` and the same for `Task`.
- [ ] **Step 4: Dedupe check:** a third `send-lead` with a different external id but the same phone and email. Expected: `synced`, **no** new Lead (count unchanged), `Campaign_Detail__c` updated. Then `send-lead -- --dup` twice. Expected: one inbox row.
- [ ] **Step 5: Cleanup:** ask the user before `sf data delete` of the test Leads (`LastName = 'Doe'`), then update README and commit `docs: M1b verified against terramark-dev`.
- [ ] **Step 6:** If Salesforce rejects `OwnerId` on create for the integration user (`INSUFFICIENT_ACCESS`), stop and rule: the likely fix is a sharing/transfer setting, not widening `Integration_API`.

## Self-review notes

- Spec coverage: §6.4 dedupe, consent-on-dedupe, DNC-never-cleared, routing (Users only, state→source→default, round-robin), retry classification; §6.7 `routing_rules`, `owner_id`, `needs_review`; §8 integration tests with `nock`. Calls, Apex, bulk export stay in M3–M5.
- Types: `SalesforceLeadRecord`, `findLead/createLead/updateLead`, `pickOwner`, and the extended `upsertLead` result are defined once (Tasks 1–3) and used unchanged in Tasks 4–5.
- Known limits, to document in the ADR: phone matching is exact-string (`+1…` E.164), so Leads typed by humans in another format are not found; REST upsert is not used.
