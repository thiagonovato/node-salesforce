# Runbook

How to operate the Lead Intake & Routing Service and respond to incidents.
Commands assume the target scripts in AGENTS.md; update this file as they are implemented.

## Health

`GET /health` reports: database reachable, Salesforce auth OK, Salesforce daily API requests
remaining. Alert when remaining < 20% or auth fails.

Key queries:

```sql
-- backlog and failures
SELECT status, count(*) FROM leads_inbox GROUP BY status;
-- oldest pending lead (sync lag)
SELECT now() - min(created_at) AS lag FROM leads_inbox WHERE status = 'pending';
```

## Incidents

### Salesforce is down or slow
- **Symptom:** pending backlog grows; worker logs 5xx/timeouts.
- **Impact:** leads delayed, not lost (outbox).
- **Action:** nothing to fix in the API. Watch backlog. Check https://status.salesforce.com.
  When it recovers, the worker drains the backlog on its own (exponential backoff).
- **If leads hit `failed`** (max attempts): replay them, see below.

### API limit exhausted (`REQUEST_LIMIT_EXCEEDED`)
- **Symptom:** `/health` shows ~0 remaining; worker backs off.
- **Action:** find who is spending calls (Setup → Company Information, API usage; Event
  Monitoring if licensed). Pause the bulk export if it is running. Leads resume when the
  rolling 24h window frees up.
- **Prevent:** reports read Postgres, not Salesforce; bulk work uses Bulk API.

### JWT auth fails (`invalid_grant`)
- **Likely:** certificate expired, integration user deactivated or permission set removed,
  consumer key rotated.
- **Action:** `sf org login jwt …` manually (see salesforce-setup.md §6) to get the exact error.
  For an expired cert: generate a new one, upload to the app, deploy the new key to the secret store,
  restart.

### Replay failed leads
1. Inspect: `SELECT id, attempts, last_error FROM leads_inbox WHERE status = 'failed';`
2. Fix the cause (missing field, permission, bad routing rule).
3. Reset: `UPDATE leads_inbox SET status = 'pending', attempts = 0, next_attempt_at = now() WHERE id = ANY(:ids);`
   Replays are safe: the worker looks the Lead up by external id first and updates it instead of
   creating a second one (ADR 0006). A `no routing rule` error means `routing_rules` is empty:
   run `ROUTING_OWNER_IDS=<user ids> npm run seed:routing`, then reset the leads.

### Rotate a webhook secret
1. Add the new secret alongside the old one (the API accepts both during rotation; implement in M1).
2. Update the sender. 3. Remove the old secret.

### TCPA complaint
1. Normalize the phone to E.164.
2. `SELECT * FROM consent_records WHERE phone_e164 = :phone ORDER BY created_at;`
3. Export: consent text shown, timestamp, IP, user agent, page URL, certificate URL, gate decision.
4. Add the number to `dnc_numbers` and set `Do_Not_Call__c` on the Lead in Salesforce.

### Unmatched calls
`call_events` with status `unmatched` = callers with no Lead. Review weekly; may indicate a
tracking number mapped to the wrong source or leads that came by phone only.
