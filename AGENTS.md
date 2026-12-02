# AGENTS.md

Guidance for any AI coding agent (Claude Code, Codex, Cursor, …) working in this repo.

## What this is

**Lead Intake & Routing Service**: a Node/TypeScript API plus a Salesforce (SFDX) project that
together model a performance-marketing lead loop:

ad/landing page → lead with TCPA consent → Salesforce Lead routed to a rep → call tracked →
Opportunity won → conversion reported back → ROI per source.

Source of truth for scope and behavior:
[`docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md`](docs/superpowers/specs/2026-12-01-lead-intake-routing-design.md).
Read it before changing anything non-trivial. If code and spec disagree, stop and ask.

## Repository layout

```
api/            Node 20+ / TypeScript service (webhooks, sync worker, reports)
salesforce/     SFDX project: custom fields, permission set, Flows, Apex
docs/
  superpowers/specs/   design docs
  superpowers/plans/   implementation plans
  adr/                 architecture decision records (NNNN-title.md)
  runbook.md           operating the service
  salesforce-setup.md  org, integration user, JWT auth
  tcpa.md              compliance rules implemented and why
  glossary.md          domain terms (SOQL, TCPA, DNC, outbox, …)
docker-compose.yml     local Postgres
```

## Commands

```bash
cd api && npm install
npm run dev                        # ensures api/.env, starts Postgres + Adminer (Docker, waits healthy), API + worker in watch mode
npm run db:down / npm run db:reset # stop Postgres / stop and wipe data
npm run migrate                    # apply SQL migrations to the dev database
npm run send-lead [-- --no-consent|--dnc|--dup]  # post a signed demo lead
npm test                           # unit + integration (starts Postgres if needed)
npm run typecheck
docker compose up --build          # (repo root) full stack in containers

# Planned (not built yet): npm run lint, npm run sync:bulk
cd salesforce
sf project deploy start --target-org terramark-dev
sf apex run test --target-org terramark-dev --code-coverage --result-format human
```

## Engineering rules

### General
- Follow the spec's milestones in order (M0 → M6). Every milestone must leave a working demo.
- Small, focused changes. Test first for logic (TDD), especially the TCPA gate, routing,
  idempotency and retry.
- Record non-obvious decisions as an ADR in `docs/adr/` (context, decision, consequences).
- Code, comments, docs and commit messages in **English**.
- Conventional Commits (`feat(api): …`, `fix(sf): …`). No AI attribution lines in commits or PRs.

### API (TypeScript)
- `strict` TypeScript, ESM. No `any` without a comment explaining why.
- Validate every external input at the edge with zod. Internal code trusts typed data.
- Webhooks verify HMAC on the **raw** body before parsing.
- Idempotency is mandatory on every webhook (unique keys in Postgres, not in-memory checks).
- Return `202` only after the row is committed. Never call Salesforce inside the request path.
- SQL is plain and visible (migrations are `.sql` files). Parameterized queries only.
- Salesforce calls go through one client module (auth, retry, error mapping). No `jsforce`
  imports elsewhere.

### Salesforce
- Metadata lives in `salesforce/force-app`. Never change the org by hand without pulling the
  change back into source (`sf project retrieve start`).
- Apex must be bulk-safe: no SOQL or DML inside loops, triggers delegate to a handler class.
- Callouts only from async context (Queueable) and only through the Named Credential.
- Apex test coverage ≥ 90% for new classes. Use `HttpCalloutMock`; never call real endpoints.
- Prefer Flow for simple record automation; use Apex when callouts, complex logic or tests
  are needed (see spec §5).
- Integration user gets only the `Integration_API` permission set. Do not widen it casually.

### Security, privacy, compliance (non-negotiable)
- Never log PII: phone, email, names, IP, consent text. Log internal ids.
- Never commit secrets, `.env`, private keys (`*.key`, `*.pem`) or `sfdx` auth files.
- A lead without valid consent is rejected and **never** sent to Salesforce.
- `consent_records` is insert-only.
- Agents do not create Salesforce accounts, enter passwords, or deploy to an org without the
  user's explicit go-ahead.

## Definition of done (per change)
- Tests added/updated and passing; lint and typecheck clean.
- Spec, README or runbook updated if behavior or operations changed.
- No PII in new log lines; no new secrets in the diff.
