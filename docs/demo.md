# Demo script (target: ~5 minutes)

To be finalized as milestones land. Each step names the milestone it needs.

Start with `cd api && npm run dev`. Steps 1–5 work today against the **stubbed** Salesforce
gateway (`salesforce.mode: "stub"`). With `SALESFORCE_MODE=live` (and `npm run seed:routing`)
the same steps create real Leads in the org, owned round-robin by the routed users.

1. **Health:** `curl localhost:3000/health` → `{"status":"ok","db":"ok","salesforce":{"mode":"stub"}}`.
2. **Lead accepted:** `npm run send-lead` → `202 {id, status: "pending"}`. Within ~2 s the API log
   shows `salesforce.stub.upsertLead` (external id only, no PII) and
   `curl localhost:3000/leads/<id>` shows `synced` with a `00Q…` id.
3. **Idempotency:** `npm run send-lead -- --dup` twice → `202` then `200` with the same id.
4. **TCPA rejection:** `npm run send-lead -- --no-consent` and `-- --dnc` → `422`
   (`CONSENT_MISSING`, `ON_DNC`). `consent_records` holds both rejections; `leads_inbox` has neither.
5. **Resilience:** stop the API (`Ctrl-C`), send leads is refused, but already-accepted leads stay
   `pending` in Postgres and sync after restart (the claim lease makes crashed work claimable again).
6. **Flows (M2):** the new Lead has a "Call within 5 minutes" Task; a lead with consent false
   created in the UI gets `Do_Not_Call__c` checked.
7. **Call (M3):** POST a call event for the lead's phone → Task "Inbound call" on the Lead.
8. **Closed loop (M4):** convert the Lead, set the Opportunity to Closed Won →
   `/webhooks/conversions` receives it (show API log line, no PII).
9. **ROI (M5):** `npm run sync:bulk`, then `GET /reports/lead-flow?groupBy=source`.

Same phone every run means the second lead links to the first Lead (dedupe). Use
`npm run send-lead -- --new-person` for a new phone, which creates a new Lead routed to the next owner.

Helper: `api/scripts/send-lead.ts` signs and posts a demo lead (`X-Source` + `X-Signature` headers).
