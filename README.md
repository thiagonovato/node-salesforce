# Lead Intake & Routing Service

A small, production-minded version of a performance-marketing lead pipeline:
**capture leads with TCPA consent → sync and route them in Salesforce → track calls →
report won deals back → measure ROI per source.**

Built with Node.js/TypeScript, PostgreSQL and Salesforce (REST, Bulk API 2.0, SOQL, Apex, Flows).

> Status: **M1a (lead ingestion with stubbed Salesforce) implemented; Salesforce side not started.**
> Design: [`docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md`](docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md)

## Why it exists

In performance marketing every lead was paid for. Two failures matter most:

1. **Losing a lead**: Salesforce is down or rate-limited, and the lead silently disappears.
2. **Calling without consent**: one TCPA violation costs $500–$1,500 *per call or text*.

This service is designed around those two failures.

## Architecture

```
Ad / landing page ─► POST /webhooks/leads ─► validate ─► TCPA gate ─► Postgres outbox
Call tracking     ─► POST /webhooks/calls ─► Postgres
                                                │
                           sync worker ─────────┴─► dedupe (SOQL) ─► route ─► upsert ─► Salesforce Lead
                                                                                       │
                                     Flow: no consent → Do_Not_Call__c · consent → "call in 5 min" Task
                                                                                       │
                                               Opportunity Closed Won ─► Apex Queueable callout
                                                                                       │
                           POST /webhooks/conversions ◄────────────────────────────────┘
                           Bulk API 2.0 export ─► GET /reports/lead-flow (cost per lead, ROI)
```

| Concern | Lives in | Why |
|---|---|---|
| External webhooks, consent evidence, retries, reporting | Node API + Postgres | Keeps the org private, survives Salesforce outages, spares API limits |
| Simple record automation | Salesforce Flow | Ops can change it without a deploy of code |
| Callouts, bulk-safe logic, tested automation | Apex | Needs code and tests |

Decisions and trade-offs: [`docs/adr/`](docs/adr/).

## Repository

| Path | What |
|---|---|
| `api/` | Node/TypeScript service: lead webhook, TCPA gate, outbox, sync worker (stubbed Salesforce) |
| `salesforce/` | SFDX project: Lead fields, permission set, Flows, Apex *(coming)* |
| `docs/salesforce-setup.md` | Developer Edition org, integration user, JWT auth |
| `docs/tcpa.md` | Compliance rules implemented |
| `docs/runbook.md` | Operating and incident playbook |
| `docs/demo.md` | End-to-end demo script |
| `docs/glossary.md` | Domain terms |

## Getting started

Not scaffolded yet. Target workflow:

```bash
cd api && npm install
npm run dev        # creates api/.env if missing, starts Postgres + Adminer in Docker, waits, runs the API
```

Full stack in containers (same image used for deploy): `docker compose up --build`.

Browse the database in a web UI (Adminer), started by `npm run dev` (or alone with `npm run db:ui`): <http://localhost:8080>
(System `PostgreSQL`, Server `db`, Username/Password/Database `terramark`). Dev only.

Salesforce org setup: [`docs/salesforce-setup.md`](docs/salesforce-setup.md).

## Roadmap

| Milestone | Scope | Status | Done so far |
|---|---|---|---|
| M0 | Repo, Postgres, Salesforce JWT auth, `/health` | ✅ | Docker Postgres + Adminer, migrations, JWT Bearer client, `/health` shows Salesforce auth and API usage (verified live on `terramark-dev`) |
| M1a | Lead webhook, TCPA gate, outbox, sync worker → **stubbed** Salesforce gateway | ✅ | HMAC webhook, consent gate, idempotent inbox, retry/backoff worker, dockerized demo (`docs/demo.md`) |
| M1b | Real Salesforce gateway (dedupe, create/update) + routing | ✅ | `routing_rules` with atomic round-robin, client lead operations, `LiveSalesforceGateway`, ADR 0006. Verified live against `terramark-dev`: owners alternate between two users, one Task per Lead, same person dedupes to one Lead, the org's fuzzy duplicate rule no longer drops leads |
| M2 | Salesforce fields, permission set, Flows | ✅ | 7 Lead fields (incl. custom `Do_Not_Call__c`, ADR 0005), `Integration_API` and `Lead_Consent_Admin` permission sets, `Lead_Consent_Guard` and `Lead_Speed_To_Lead` Flows, deployed and checked with a rollback script |
| M3 | Call events → Salesforce Tasks | ☐ | |
| M4 | Apex: Closed Won → conversion callout | ☐ | |
| M5 | Bulk API export + lead-flow / ROI report | ☐ | |
| M6 | CI, Dockerfile, runbook polish | ☐ partial | Dockerfile and compose done; CI, lint and runbook polish pending |

## What I would do next in production

- Replace the polling worker with SQS + a worker on ECS/Lambda; RDS Postgres; Secrets Manager.
- Scratch org per pull request in CI.
- Real integrations: ad platform conversion APIs, call tracking, dialer.
- Calling-hours enforcement by consumer time zone in the dialer integration.
