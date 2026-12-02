# Demo script (target: ~5 minutes)

To be finalized as milestones land. Each step names the milestone it needs.

1. **Health (M0):** `curl localhost:3000/health`: DB ok, Salesforce ok, API calls remaining.
2. **Lead accepted (M1):** POST a signed lead with consent → `202`. Show the row in `leads_inbox`
   going `pending → synced` and the Lead in Salesforce with consent fields and owner.
3. **Idempotency (M1):** POST the same lead again → `200`, same id, no duplicate in Salesforce.
4. **TCPA rejection (M1):** POST a lead without consent, and one on the DNC list → `422`.
   Show `consent_records` has both, Salesforce has neither.
5. **Resilience (M1):** stop network / point to a bad URL → lead stays `pending`, retries;
   restore → syncs.
6. **Flows (M2):** the new Lead has a "Call within 5 minutes" Task; a lead with consent false
   created in the UI gets `DoNotCall` checked.
7. **Call (M3):** POST a call event for the lead's phone → Task "Inbound call" on the Lead.
8. **Closed loop (M4):** convert the Lead, set the Opportunity to Closed Won →
   `/webhooks/conversions` receives it (show API log line, no PII).
9. **ROI (M5):** `npm run sync:bulk`, then `GET /reports/lead-flow?groupBy=source`.

Helper: `scripts/sign.sh` (to be written) computes the HMAC header for curl.
