# Salesforce Foundation (M0 + M2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the Salesforce side (custom fields, permission set, two Flows) and make the API authenticate to the org with JWT Bearer, reported by `GET /health`.

**Architecture:** An SFDX project in `salesforce/` holds all org metadata as source. The API gets one new module, `src/salesforce/client.ts`, which signs a JWT, exchanges it for an access token and exposes a `jsforce` connection plus `getLimits()`. `/health` calls it only when `SALESFORCE_MODE=live`. The stub gateway and the worker are untouched: real upsert/dedupe/routing is M1b, a separate plan.

**Tech Stack:** SFDX metadata (API 68.0), Salesforce CLI 2.159+ (needs Node 22), `jsforce`, `jsonwebtoken`, vitest, `nock`.

**Spec:** `docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md` (§6.5, §6.6, §7, §10 M0/M2). Also `docs/salesforce-setup.md`, `docs/adr/0003-jwt-bearer-auth-with-integration-user.md`.

## Global Constraints

- Org alias `terramark-dev`, username `thiagonovato.8b24880b75f6@agentforce.com`, API version `68.0`.
- `sf` commands run under **Node 22** (`nvm use 22.23.5`); the API runs under Node 20.
- Ask the user before `sf project deploy start`, `sf apex run`, or anything that changes the org. `sf project deploy validate` and `sf data query` are read-only and need no ask.
- Never read, print or log the private key (`~/.terramark/server.key`). Never type credentials. The user creates the integration user, certificate and External Client App.
- `jsforce` is imported only in `api/src/salesforce/client.ts`.
- No PII in logs: no username, phone, email, token or key material. Log ids and error codes.
- Integration user gets only the `Integration_API` permission set.
- Conventional Commits in English, no AI attribution. TDD for API code. Apex not needed in this plan.
- Update `docs/salesforce-setup.md`, README roadmap and `api/.env.example` when behavior changes.

## Review Focus

1. `SF_PRIVATE_KEY_PATH` starts with `~` or the file is missing/unreadable: startup in live mode fails with a clear message that does not include the key or path contents.
2. Salesforce is down or auth fails at boot: the API still starts; `/health` returns 503 with `salesforce.ok=false`, never a stack trace or token.
3. Access token expired mid-run (401 `INVALID_SESSION_ID`): client re-authenticates once, then fails; no infinite loop.
4. `SALESFORCE_MODE=stub` (default, and in all existing tests): `/health` never touches the network.
5. `DailyApiRequests.Remaining` low or missing in `/limits`: reported as-is (`null` when absent), not a crash.

---

## File Structure

```
salesforce/
  sfdx-project.json
  force-app/main/default/
    objects/Lead/fields/*.field-meta.xml      (6 fields)
    permissionsets/Integration_API.permissionset-meta.xml
    flows/Lead_Consent_Guard.flow-meta.xml
    flows/Lead_Speed_To_Lead.flow-meta.xml
  scripts/flow-check.apex                     (savepoint + rollback verification)
api/src/config.ts                             (modify)
api/src/salesforce/client.ts                  (create)
api/src/http/healthRoutes.ts                  (modify)
api/src/app.ts, api/src/main.ts               (modify: pass the client to health)
api/test/salesforce/client.test.ts            (create)
api/test/config.test.ts, api/test/http/health.test.ts (modify)
```

### Task 1: SFDX project, Lead fields, permission set

**Files:**
- Create: `salesforce/sfdx-project.json` (`sourceApiVersion: "68.0"`, one package dir `force-app`)
- Create: six `salesforce/force-app/main/default/objects/Lead/fields/<Name>.field-meta.xml`
- Create: `salesforce/force-app/main/default/permissionsets/Integration_API.permissionset-meta.xml`
- Modify: `.gitignore` only if `salesforce/.sf`-style folders are not already covered

**Interfaces:**
- Produces: Lead fields `Do_Not_Call__c` (Checkbox, default false; the standard `DoNotCall` does not exist in this org, ADR 0005), `External_Id__c` (Text 100, External ID, Unique, case-sensitive), `TCPA_Consent__c` (Checkbox, default false), `Consent_Timestamp__c` (DateTime), `Consent_Text__c` (LongTextArea 32768, 5 visible lines), `Consent_Proof_Url__c` (URL), `Campaign_Detail__c` (Text 255). Permission set `Lead_Consent_Admin` (field access to the seven fields, for humans). Permission set `Integration_API`: `ApiEnabled`; Lead read/create/edit; Task read/create/edit; Opportunity read; read+edit field permission on the six fields. Nothing else.

- [ ] **Step 1: Write the metadata** exactly as listed above.
- [ ] **Step 2: Validate without changing the org**
  Run: `cd salesforce && sf project deploy validate --source-dir force-app --target-org terramark-dev`
  Expected: `Status: Succeeded`, no component errors.
- [ ] **Step 3: Ask the user for a go-ahead, then deploy**
  Run: `sf project deploy start --target-org terramark-dev`
  Expected: Succeeded; then `sf data query --target-org terramark-dev --query "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName='Lead' AND QualifiedApiName LIKE '%\_\_c'"` lists the six fields.
- [ ] **Step 4: Commit** `feat(sf): lead consent fields and Integration_API permission set`

### Task 2: Flows `Lead_Consent_Guard` and `Lead_Speed_To_Lead`

**Files:**
- Create: `salesforce/force-app/main/default/flows/Lead_Consent_Guard.flow-meta.xml`
- Create: `salesforce/force-app/main/default/flows/Lead_Speed_To_Lead.flow-meta.xml`
- Create: `salesforce/scripts/flow-check.apex`

**Interfaces:**
- Consumes: the Lead fields from Task 1.
- Produces: `Lead_Consent_Guard`: record-triggered, **before-save**, Lead create and update; when `TCPA_Consent__c = false` set `Do_Not_Call__c = true`. `Lead_Speed_To_Lead`: record-triggered, **after-save**, Lead create only; when `TCPA_Consent__c = true` create a Task (`Subject = "Call new lead within 5 minutes"`, `ActivityDate = today`, `OwnerId = Lead.OwnerId`, `WhoId = Lead.Id`, `Priority = High`, `Status = Not Started`). Both Active.

- [ ] **Step 1: Write the verification script first** `flow-check.apex`: set a savepoint; insert one Lead with `TCPA_Consent__c=false` and one with `true`; `System.assertEquals(true, <no-consent lead>.Do_Not_Call__c)` after re-query; `System.assertEquals(0, tasks for the no-consent lead)`; `System.assertEquals(1, tasks for the consent lead)` with the Subject above; finish with `Database.rollback(sp)` so no data remains.
- [ ] **Step 2: Run it before the Flows exist** (ask the user first, it executes in the org): `sf apex run --file scripts/flow-check.apex --target-org terramark-dev`. Expected: FAIL on the first assertion.
- [ ] **Step 3: Write both Flow files**, then `sf project deploy validate` (Expected: Succeeded) and, after the user's go-ahead, `sf project deploy start`.
- [ ] **Step 4: Re-run the script.** Expected: no assertion error. Then `sf data query --query "SELECT COUNT() FROM Lead WHERE LastName LIKE 'FlowCheck%'"` returns 0 (rollback worked).
- [ ] **Step 5: Commit** `feat(sf): consent guard and speed-to-lead flows`

### Task 3: Integration user, certificate, External Client App (human checkpoint)

**Files:**
- Modify: `docs/salesforce-setup.md` (add the Node 22 note for `sf`, the real org username, and any UI wording that differs from what the user sees)

- [ ] **Step 1: User** creates the integration user (Salesforce Integration license, `Integration_API` permission set), generates the certificate under `~/.terramark/` with the `openssl` command in `docs/salesforce-setup.md` §4, creates the External Client App with JWT Bearer (§5) and copies the Consumer Key. Claude does not do these, and never reads `server.key`.
- [ ] **Step 2: User** verifies JWT login from their terminal (Node 22):
  `sf org login jwt --client-id <consumer key> --jwt-key-file ~/.terramark/server.key --username <integration username> --alias terramark-integration`
  Expected: `Successfully authorized`.
- [ ] **Step 3: Claude** runs `sf data query --target-org terramark-integration --query "SELECT COUNT() FROM Lead"` (read-only). Expected: a count, no permission error.
- [ ] **Step 4: Commit** `docs(sf): refine setup guide after first real run`

### Task 4: Config for live Salesforce mode

**Files:**
- Modify: `api/src/config.ts`, `api/.env.example`
- Test: `api/test/config.test.ts`

**Interfaces:**
- Produces: `Config.salesforceMode: 'stub' | 'live'`; `Config.salesforce: { loginUrl: string; clientId: string; username: string; privateKeyPath: string } | null` (non-null only in live mode; `~` in the key path expanded to the home directory). Env: `SALESFORCE_MODE` (default `stub`), `SF_LOGIN_URL` (default `https://login.salesforce.com`), `SF_CLIENT_ID`, `SF_USERNAME`, `SF_PRIVATE_KEY_PATH`.

- [ ] **Step 1: Write failing tests** in `config.test.ts`: `stub` mode ignores missing `SF_*` and gives `salesforce: null`; `live` mode with all four vars gives the object with an absolute key path (input `~/.terramark/server.key`); `live` with `SF_CLIENT_ID` missing throws `Invalid configuration: SF_CLIENT_ID` (names only, no values).
- [ ] **Step 2: Run** `cd api && npx vitest run test/config.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3: Implement** in `config.ts` using zod (`SALESFORCE_MODE: z.enum(['stub','live'])`, then a refinement requiring the `SF_*` vars when live). Update `.env.example` comments.
- [ ] **Step 4: Run** the same command plus `npm run typecheck`. Expected: PASS, clean.
- [ ] **Step 5: Commit** `feat(api): live Salesforce mode configuration`

### Task 5: JWT Bearer client

**Files:**
- Create: `api/src/salesforce/client.ts`
- Test: `api/test/salesforce/client.test.ts`
- Modify: `api/package.json` (add `jsforce`, `jsonwebtoken`, `@types/jsonwebtoken`, `nock` as dev)

**Interfaces:**
- Consumes: `Config['salesforce']` from Task 4; `SalesforceError(message, retryable)` from `src/salesforce/gateway.ts`.
- Produces:
  ```ts
  export interface SalesforceClient {
    getLimits(): Promise<{ dailyApiRequestsRemaining: number | null }>;
  }
  export function createSalesforceClient(cfg: NonNullable<Config['salesforce']>): SalesforceClient;
  ```
  The assertion is RS256 with `iss=clientId`, `sub=username`, `aud=loginUrl`, expiry 3 minutes; the exchange is `POST {loginUrl}/services/oauth2/token`, `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`. The access token is cached in memory and never logged. Auth is lazy (first call), so constructing the client never touches the network or the key file.

- [ ] **Step 1: Write failing tests** (generate a throwaway RSA key in the test, never a real one; mock Salesforce with `nock`): (a) `getLimits` authenticates, then GETs `/services/data/v68.0/limits` with `Authorization: Bearer <token>` and returns `DailyApiRequests.Remaining`; (b) the token is reused on a second call (one token request); (c) a 401 `INVALID_SESSION_ID` on `/limits` triggers exactly one re-auth and one retry, and a second 401 throws; (d) token endpoint `invalid_grant` throws `SalesforceError` with `retryable=false` and a message without the token or key; (e) a missing key file throws a `SalesforceError` naming the config variable, not the path contents; (f) `/limits` without `DailyApiRequests` returns `null`.
- [ ] **Step 2: Run** `npx vitest run test/salesforce/client.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `createSalesforceClient`.** Sign with `jsonwebtoken`, exchange with `fetch`, build a `jsforce.Connection({ instanceUrl, accessToken, version: '68.0' })` for the `/limits` call. 5xx and network errors map to `retryable=true`, auth rejections to `false`.
- [ ] **Step 4: Run** the test file and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): Salesforce JWT bearer client`

### Task 6: `/health` reports Salesforce

**Files:**
- Modify: `api/src/http/healthRoutes.ts`, `api/src/app.ts`, `api/src/main.ts`
- Test: `api/test/http/health.test.ts`

**Interfaces:**
- Consumes: `SalesforceClient | null` from Task 5 (null in stub mode).
- Produces: `GET /health` body gains `salesforce`: `{ mode: 'stub' }` in stub mode; `{ mode: 'live', ok: true, dailyApiRequestsRemaining: number | null }` when auth works; `{ mode: 'live', ok: false }` otherwise, with HTTP 503. DB failure behavior is unchanged.

- [ ] **Step 1: Write failing tests** with a fake `SalesforceClient`: stub mode returns `salesforce.mode === 'stub'` and 200 with no client calls; live+ok returns 200 and the remaining count; live with `getLimits` throwing returns 503 and a body with no error text; DB down still returns 503.
- [ ] **Step 2: Run** `npx vitest run test/http/health.test.ts`. Expected: new tests FAIL.
- [ ] **Step 3: Implement** the route change; in `main.ts` build the client only when `config.salesforce` is non-null and pass it to `buildApp`.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: all green.
- [ ] **Step 5: Real check (user's `.env` has the `SF_*` values):** `SALESFORCE_MODE=live npm run dev`, then `curl localhost:3000/health`. Expected: 200 with `salesforce.ok: true` and a remaining-calls number.
- [ ] **Step 6: Update docs and commit:** README roadmap (M0 ✅, M2 ✅), `docs/salesforce-setup.md` §6 pointer, then `feat(api): health reports Salesforce auth and API limits`

## Self-review notes

- Spec coverage: §6.6 fields, permission set and both Flows (Tasks 1-2); §6.5 JWT auth and §6.2 `/health` (Tasks 5-6); §7 key handling and log redaction (Global Constraints, Tasks 3 and 5). Apex, bulk export, dedupe, routing and the real upsert are out of scope here (M1b, M3-M5).
- Types: `SalesforceClient`, `Config['salesforce']` and `SalesforceError` are defined once and reused unchanged in Tasks 4-6.
