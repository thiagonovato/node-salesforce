# Lead Intake & Routing Service — Design

- **Date:** 2026-12-01
- **Status:** Draft, awaiting approval
- **Author:** Thiago Novato (with Claude)

## 1. Intent

Portfolio project for the **Lead Software Engineer** interview at TerraMark USA, a performance
marketing company. The role owns Salesforce integrations, lead and call tracking, reporting, and
TCPA compliance as the company's first engineer.

The project is a small, working version of TerraMark's core loop:

```
ad / landing page → lead captured with consent → lead in Salesforce, routed to a rep
→ call tracked → opportunity won → conversion reported back → ROI per source
```

It must show, in a few minutes of demo and a readable repo:

1. End-to-end system design with defensible trade-offs (the job's "system design judgment").
2. Salesforce on **both sides**: external integration (REST, Bulk, SOQL) and in-platform
   development/administration (Apex, Flows, custom metadata, permissions).
3. Awareness of the business: lead loss is lost ad spend, TCPA violations are existential.
4. Engineering hygiene a sole engineer would set up: tests, CI, docs, runbook, ADRs.

The repo link goes in the application email ("a link to your GitHub… or a short note about a
system you designed"). The README is the interview talking script.

## 2. Goals, non-goals, anti-goals

### Goals
- G1. Receive leads by webhook, enforce TCPA consent, never lose an accepted lead.
- G2. Sync leads to Salesforce idempotently (upsert by External ID), with dedupe and routing.
- G3. Record inbound call events as Salesforce Tasks on the matching Lead.
- G4. Close the attribution loop: Salesforce Opportunity "Closed Won" → Apex callout → API.
- G5. Lead-flow / ROI report per source and day.
- G6. Salesforce metadata (fields, permission set, flows, Apex) versioned as code (SFDX).
- G7. Tests on both sides, CI, README with diagram, ADRs, runbook.

### Non-goals
- No UI. Reports are JSON endpoints (a chart in the README is enough).
- No real integrations with ad platforms, CallRail, or dialers. Payloads mimic their shape;
  outbound "send to ad platform" is a logged stub.
- No production cloud deploy. A Dockerfile and a written AWS deployment path are enough.
- No multi-tenant support, no auth for end users. Machine-to-machine auth only.
- No lead purchase/resale marketplace logic.

### Anti-goals (would make it a failure even if it "works")
- An accepted lead (HTTP 2xx returned) that never reaches Salesforce and leaves no trace.
- A lead marked callable in Salesforce without stored proof of consent.
- PII (phone, email, name, IP) in logs.
- Secrets committed to the repo.
- Scope that cannot be demoed end to end by interview time. Cut features, not quality.

## 3. Constraints

- **Time:** interview on 2026-12-02. Milestones (section 10) are ordered so that stopping after
  any milestone still leaves a coherent demo.
- **Salesforce org:** free Developer Edition. 2 full user licenses, ~5 MB data storage,
  ~15k API calls/24h. Created by the user (the agent never handles credentials).
- **Callouts from Salesforce** need a public HTTPS URL. Locally this means a tunnel
  (cloudflared or ngrok) to the API.
- **Stack** (chosen to match the job ad: "TypeScript/Node.js", "Solid SQL", "Salesforce REST
  and Bulk APIs"): Node 20+, TypeScript (strict), PostgreSQL 16, Salesforce CLI (`sf`).
- Everything runs locally with `docker compose` + `npm`.

## 4. Approaches considered

| | Approach | Trade-offs |
|---|---|---|
| **A (chosen)** | **Node API + Postgres + Salesforce.** API accepts and stores the lead (outbox), a worker syncs it to Salesforce. Salesforce-side logic in Flows and Apex. | More moving parts. In exchange: no lead lost on Salesforce outage or API limits; consent evidence stored independently of the CRM; reports don't spend Salesforce API calls; clear separation of what belongs in vs. out of Salesforce. Best showcase for the role. |
| B | Stateless Node proxy straight to Salesforce. | Simplest. Loses leads when Salesforce is down or rate-limited, no independent consent record, reporting burns API limits. Weak answer to "what if Salesforce is down?". |
| C | All in Salesforce: Apex `@RestResource` receives leads directly. | Fewest services. Exposes the org publicly, governor limits on every inbound request, compliance evidence lives only in the CRM, little to show for the "Node/TypeScript" requirement. |

Approach A was agreed in conversation. Keeping Postgres was the agent's recommendation
(user did not object). Dropping it means falling back to B.

## 5. Architecture

```
                        ┌──────────────────────────── api/ (Node + TS) ───────────────────────────┐
Ad / landing page ─────►│ POST /webhooks/leads ─► validate ─► TCPA gate ─► leads_inbox (pending)  │
CallRail-like     ─────►│ POST /webhooks/calls ─► validate ─► call_events (pending)               │
Salesforce Apex   ─────►│ POST /webhooks/conversions ─► conversions                               │
                        │                                                                         │
                        │ sync worker (poll, SKIP LOCKED) ─► dedupe (SOQL) ─► route ─► upsert     │──► Salesforce
                        │ bulk export job (Bulk API 2.0) ─► sf_* snapshot tables                  │◄── (REST, Bulk)
                        │ GET /reports/lead-flow, GET /leads/:id, GET /health                     │
                        └───────────────────────────────┬─────────────────────────────────────────┘
                                                        ▼
                                                   PostgreSQL

Salesforce org (salesforce/ SFDX project)
  Lead custom fields · Integration permission set
  Flow (before-save): no consent → Do_Not_Call__c = true
  Flow (after-save, create): consent → Task "Call within 5 min" for owner (speed-to-lead)
  Apex trigger + Queueable: Opportunity → Closed Won → callout to /webhooks/conversions
```

### Where each responsibility lives (and why)
- **Node API:** anything facing external systems (ad sources, call tracking), compliance
  evidence, durability/retries, reporting. Keeps the org private and spares governor limits.
- **Flow:** simple record automation an ops/admin person may want to change without a
  developer ("clicks before code").
- **Apex:** logic that needs callouts, bulk-safe processing, or automated tests.

## 6. Components

### 6.1 Repository layout
```
terramark/
  api/                       Node + TypeScript service
  salesforce/                SFDX project (force-app/main/default/...)
  docs/
    superpowers/specs/       this design
    superpowers/plans/       implementation plan(s)
    adr/                     architecture decision records
    runbook.md, salesforce-setup.md, tcpa.md, glossary.md
  docker-compose.yml         Postgres (+ optional API)
  .github/workflows/ci.yml
  AGENTS.md, CLAUDE.md, README.md
```

### 6.2 API endpoints

All webhooks authenticate with **HMAC-SHA256** of the raw body in `X-Signature`
(one secret per source, from env). Invalid signature → 401. All bodies validated with zod;
invalid → 400 with field errors (no PII echoed).

**`POST /webhooks/leads`**
```json
{
  "source": "facebook",                 // enum: facebook | google | landing_page
  "externalLeadId": "fb-123456",        // id from the source; used for idempotency
  "firstName": "Jane", "lastName": "Doe",
  "email": "jane@example.com",          // optional if phone present
  "phone": "(941) 555-1234",            // normalized to E.164
  "state": "FL", "postalCode": "34202",
  "campaign": "fl-solar-q4", "adId": "a-987",
  "consent": {
    "given": true,
    "text": "By clicking Submit I agree that TerraMark may call/text me…",
    "timestamp": "2026-12-01T14:03:00Z",
    "ip": "203.0.113.10",
    "userAgent": "…",
    "pageUrl": "https://example.com/solar",
    "certificateUrl": "https://cert.trustedform.com/…"   // optional
  }
}
```
- Idempotency key: `(source, externalLeadId)`. Repeat → 200 with the existing record id,
  no duplicate.
- Responses: `202 { id, status: "pending" }` accepted · `422 { reason }` rejected by TCPA gate
  (rejection is still stored, see 6.3) · `400` invalid · `401` bad signature.

**`POST /webhooks/calls`** (shape inspired by call-tracking webhooks)
```json
{ "callId": "c-1", "callerPhone": "+19415551234", "trackingNumber": "+18005550000",
  "source": "google", "startedAt": "…", "durationSeconds": 184, "answered": true,
  "recordingUrl": "https://…" }
```
Idempotent on `callId`. Stored, then synced to Salesforce as a Task (6.5).

**`POST /webhooks/conversions`** (called by Apex)
```json
{ "opportunityId": "006…", "leadExternalId": "facebook:fb-123456",
  "amount": 12000, "closedAt": "…" }
```
Idempotent on `opportunityId`. Stored; "forward to ad platform" is a logged stub.

**`GET /leads/:id`** — sync status of one lead (pending / synced / failed / rejected),
Salesforce Id, attempts, last error. No PII beyond what is needed.

**`GET /reports/lead-flow?from=&to=&groupBy=source|day`** — per group: received, rejected
(TCPA), synced, failed, contacted (≥1 answered call), converted, revenue, spend, cost per lead,
ROI. Spend comes from a seeded `ad_spend` table. Definitions in 6.8.

**`GET /health`** — DB reachable, Salesforce auth OK, Salesforce API usage
(from the `Sforce-Limit-Info` response header, read through a cheap REST call: the integration
license cannot call `/limits`, which answers `API_DISABLED_FOR_ORG`; see ADR 0005 note)
(e.g. `DailyApiRequests` remaining).

### 6.3 TCPA gate
Rules, in order (first failure rejects):
1. `consent.given` must be true and `consent.text`, `timestamp`, `ip`, `pageUrl` present.
2. Phone must parse as a valid US number (E.164).
3. Phone not in the internal `dnc_numbers` table (seeded; stands in for national + internal
   DNC lists).

Every attempt, accepted or rejected, writes an immutable `consent_records` row (consent fields,
decision, reason). Rejected leads are never sent to Salesforce.

Calling-hours enforcement (8am–9pm in the consumer's time zone) is out of scope for the API.
It belongs to the dialer and is documented in `docs/tcpa.md` as a future item.

### 6.4 Lead sync worker
- In-process poller (interval from env, default 2s) claims rows with
  `SELECT … FOR UPDATE SKIP LOCKED` where `status = 'pending' AND next_attempt_at <= now()`.
  Safe to run multiple instances. Production path: SQS + Lambda/ECS worker (ADR).
- Steps per lead:
  1. **Dedupe:** SOQL for an existing Lead by phone or email
     (`SELECT Id, OwnerId, External_Id__c FROM Lead WHERE (Phone = :p OR Email = :e) AND IsConverted = false LIMIT 1`).
     If found with a different External ID: link (store SF Id in `leads_inbox`), do not create
     a new Lead, and update only `Campaign_Detail__c` (latest touch) plus the consent fields
     (see *Consent on dedupe* below). The existing `External_Id__c` and `LeadSource` are kept
     (first touch, see 6.8).
     **Consent on dedupe (conservative, agent's call):** the newest valid consent proof
     overwrites `TCPA_Consent__c`/`Consent_*` on the Lead. `Do_Not_Call__c` is **never cleared
     automatically**: if it is true, it stays true and the lead row is flagged
     `needs_review = true` for a human. A real opt-out must never be undone by a new form fill.
  2. **Route** (new Leads only): pick `OwnerId` from `routing_rules` (by state, then source,
     then default). Round-robin within a rule via a counter column. Targets are **Users only,
     never Queues** (the speed-to-lead Task needs a User owner). In the Developer Edition org:
     admin user + one "sales rep" user on the two full licenses; the integration user runs on
     the free **Salesforce Integration** license, so it uses no full license.
  3. **Create or update** the Lead (ADR 0006: look up first, no REST upsert), keyed by
     `External_Id__c = "<source>:<externalLeadId>"`, setting consent fields.
  4. Mark `synced` with the Salesforce Id.
- **Retry:** on 5xx, network errors, `REQUEST_LIMIT_EXCEEDED`, or an expired session
  (re-auth once): exponential backoff with jitter, max 8 attempts, then `failed` (dead letter).
  4xx validation errors from Salesforce → `failed` immediately with the error stored.
- Calls use the same mechanism: find the Lead by phone (local mapping first, SOQL fallback),
  create a Task (`Subject = "Inbound call"`, `TaskSubtype = "Call"`, `CallType = "Inbound"`,
  `CallDurationInSeconds`, `WhoId`, `Status = "Completed"`). No matching Lead →
  `unmatched` (kept, not synced). Creating Leads from calls is out of scope.

### 6.5 Salesforce integration (api side)
- **Auth:** OAuth 2.0 **JWT Bearer** flow with an External Client App / Connected App and a
  self-signed certificate. Runs as a dedicated integration user. Private key path,
  client id, username, login URL from env.
- **Client:** `jsforce` (REST, SOQL, Bulk 2.0).
- **Bulk export** (`npm run sync:bulk`, on demand; a nightly schedule in production):
  Bulk API 2.0 query jobs for Leads (Id, External_Id__c, LeadSource, Status, IsConverted,
  ConvertedOpportunityId, CreatedDate) and won Opportunities (Id, Amount, CloseDate,
  StageName) into `sf_leads` and `sf_opportunities` snapshot tables. The report joins these.

### 6.6 Salesforce org (salesforce/ SFDX)
- **Lead custom fields:** `External_Id__c` (Text 100, External ID, Unique),
  `TCPA_Consent__c` (Checkbox), `Consent_Timestamp__c` (DateTime),
  `Consent_Text__c` (Long Text), `Consent_Proof_Url__c` (URL),
  `Campaign_Detail__c` (Text). Custom `Do_Not_Call__c` (checkbox; the standard `DoNotCall` is hidden in this org, ADR 0005), standard `LeadSource`, `Phone`, `Email` used.
- **Permission set `Integration_API`:** API Enabled; Read/Create/Edit on Lead and Task;
  Read on Opportunity; field access to the custom fields. Nothing else (least privilege).
- **Flow `Lead_Consent_Guard`** (record-triggered, before-save, create and update):
  `TCPA_Consent__c = false` → `Do_Not_Call__c = true`.
- **Flow `Lead_Speed_To_Lead`** (record-triggered, after-save, create):
  `TCPA_Consent__c = true` → Task "Call new lead within 5 minutes", due now, owner = Lead owner.
- **Apex:**
  - `OpportunityTrigger` (after update) → `OpportunityTriggerHandler`: collect Opportunities whose
    `StageName` changed to Closed Won, enqueue one `ConversionCalloutQueueable` per batch
    (bulk-safe, no SOQL/DML in loops).
  - `ConversionCalloutQueueable` (`Database.AllowsCallouts`): looks up the converted Lead's
    `External_Id__c` via `Lead.ConvertedOpportunityId`, POSTs to the API through a
    **Named Credential** `Lead_Api` (URL = tunnel/public URL, HMAC secret via External Credential
    or Custom Metadata — builder's call, document it).
  - Tests with `HttpCalloutMock`, coverage ≥ 90% (platform minimum is 75%).

### 6.7 Data model (Postgres)
| Table | Purpose |
|---|---|
| `leads_inbox` | Raw payload (jsonb), normalized fields, idempotency key (unique), status, attempts, next_attempt_at, last_error, sf_lead_id, owner_id, timestamps |
| `consent_records` | Immutable consent evidence + gate decision and reason. Insert only. |
| `dnc_numbers` | Seeded do-not-call list (E.164) |
| `routing_rules` | state / source → owner ids, round-robin counter |
| `call_events` | Raw call payload, status (pending/synced/unmatched/failed), sf_task_id |
| `conversions` | From Apex, unique opportunity_id |
| `ad_spend` | Seeded spend per source per day (for ROI) |
| `sf_leads`, `sf_opportunities` | Bulk export snapshots |

Migrations are plain SQL files run by a small migration tool (builder's choice; keep SQL visible,
since the job ad asks for SQL and data modeling).

`leads_inbox` also has `needs_review boolean` (6.4) and `sf_lead_id` is **not unique**: several
inbox rows (touches) can point to one Salesforce Lead.

### 6.8 Attribution and report definitions (agent's calls)
- **Attribution model: first touch.** A Salesforce Lead belongs to the source of the inbox row
  that created it (its `External_Id__c`). Later touches are counted as "received" for their own
  source but carry no conversion credit. Multi-touch is a documented next step.
- **Source of truth for conversions and revenue: Bulk snapshots** (`sf_leads.ConvertedOpportunityId`
  → `sf_opportunities`, `StageName = 'Closed Won'`, `Amount`). So M5 does **not** depend on M4.
  The `conversions` table (Apex webhook) is the real-time event feed for forwarding to ad
  platforms; the report may show "conversions received in real time" as a cross-check only.
- **"Day" = day the lead was received** (cohort view, UTC). Spend is joined on
  `(source, day of lead receipt)`. Revenue for a cohort counts whenever the deal closes.
- Cost per lead = spend ÷ received (accepted). ROI = (revenue − spend) ÷ spend.

## 7. Security and privacy
- HMAC on every webhook. Secrets only in `.env` (gitignored); `.env.example` documents them.
- Logger redaction for phone, email, names, IP, consent text. Log ids, not people.
- Integration user with least-privilege permission set. JWT private key never in the repo.
- `consent_records` is insert-only (no update/delete in code; a DB trigger to enforce it is a
  nice-to-have).
- Data minimization in `GET /leads/:id` and error messages.

## 8. Testing
- **API unit tests** (vitest): zod schemas, phone normalization, TCPA gate, routing,
  backoff calculation, HMAC verification, report math.
- **API integration tests:** real Postgres (docker), Salesforce mocked with `nock`
  (upsert, SOQL, 503/`REQUEST_LIMIT_EXCEEDED`, expired session). Covers: duplicate webhook is
  idempotent, rejected lead never calls Salesforce, worker retries then dead-letters.
- **Apex tests:** trigger handler bulk test (200 records), callout mock, Queueable.
- **Manual end-to-end script** (`docs/demo.md`): curl a lead → see it in Salesforce with
  task → curl a call → Task on Lead → convert + win the Opportunity → conversion arrives →
  report shows ROI.

## 9. CI, delivery, operations
- GitHub Actions: install, lint, typecheck, unit + integration tests (Postgres service container).
  Salesforce job: `sf project deploy validate` against the org when a `SF_AUTH_URL` secret is
  present, otherwise skipped. Scratch orgs per PR are mentioned in an ADR as the next step.
- Dockerfile for the API. `docs/adr/` explains the AWS path (App Runner or ECS Fargate +
  RDS Postgres + SQS + Secrets Manager), not executed.
- `docs/runbook.md`: Salesforce down, API limit exhausted, JWT/cert expired, replaying failed
  leads, rotating webhook secrets, a TCPA complaint (how to pull consent evidence).

## 10. Milestones (cut line for the interview)
| # | Milestone | Demo value |
|---|---|---|
| M0 | Repo, docs, docker-compose Postgres, SF org + JWT auth working (`/health` green) | Foundation |
| M1 | `POST /webhooks/leads` + TCPA gate + inbox + worker upsert to Salesforce | **Minimum demo** |
| M2 | Salesforce metadata: fields, permission set, both Flows | Admin + Flows |
| M3 | Calls → Tasks | Call tracking |
| M4 | Apex trigger + Queueable → `/webhooks/conversions` | Apex, closed loop |
| M5 | Bulk export + `/reports/lead-flow` with ROI | Bulk API, reporting |
| M6 | CI, Dockerfile, runbook, README polish | Ownership |

**Scope decision (2026-12-01):** M1 is split. **M1a** = the API only (webhook, TCPA gate,
outbox, worker) with Salesforce behind a `SalesforceGateway` interface whose only
implementation logs and returns a fake Id. **M1b** = the real jsforce gateway (JWT, dedupe,
upsert) and routing. Plan for M1a: `docs/superpowers/plans/2026-12-01-lead-ingestion-api.md`.

If time runs out, unfinished milestones go in the README "Next steps" with the design already
written. That still answers the interview question.

## 11. Decided vs. left to the builder

**Decided:** approach A; Node + TypeScript + Postgres + jsforce; JWT Bearer auth;
upsert by External ID; outbox + polling worker; TCPA rules in 6.3; Flow vs. Apex split in 6.6;
endpoint contracts in 6.2; repo layout in 6.1; English for code and docs.

**Agent's calls after the builder review (user to confirm):** consent-on-dedupe policy (6.4),
users-only routing and license allocation (6.4), first-touch attribution, Bulk snapshot as
conversion source of truth, cohort-by-receipt day (6.8).

**Left to the builder (document the choice in an ADR when non-obvious):** HTTP framework
(Fastify preferred), migration tool, zod-to-OpenAPI or not, exact backoff constants,
lint/format setup, how the HMAC secret reaches Apex, Salesforce API version
(use the org's latest).
