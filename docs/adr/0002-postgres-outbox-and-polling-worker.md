# 0002. Postgres outbox with a polling worker

- Status: Accepted
- Date: 2026-12-01

## Context
A lead must never be lost once accepted, even if Salesforce is down or rate-limited.
Calling Salesforce inside the webhook request ties our availability to theirs.

## Decision
The webhook commits the lead to `leads_inbox` and returns `202`. An in-process worker claims
pending rows with `SELECT … FOR UPDATE SKIP LOCKED`, syncs them, and retries with exponential
backoff and jitter up to a max, then marks them `failed` (dead letter, replayable).

## Consequences
- Durable and simple: one database, no broker to run locally. Multiple instances are safe.
- Polling adds a little latency and DB load; fine at this volume.
- Production path: SQS (with DLQ) + worker on ECS/Lambda, keeping Postgres as the system of
  record for consent and reporting.
