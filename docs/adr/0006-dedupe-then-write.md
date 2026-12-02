# 0006. Look the Lead up first, then create or update (no REST upsert)

- Status: Accepted
- Date: 2026-12-02

## Context
The spec (§6.4) describes the sync step as "dedupe, route, upsert by `External_Id__c`". The
Salesforce REST upsert (`PATCH /sobjects/Lead/External_Id__c/<id>`) has two limits that matter here:
it answers `204` with no record Id when the record already exists, and it cannot express "this is
the same person but a different external id: touch only the campaign and consent fields".

## Decision
`LiveSalesforceGateway` runs one SOQL lookup (external id, else phone or email on an unconverted
Lead), then:
- nothing found: pick an owner from `routing_rules`, `POST` a new Lead;
- found with the same external id (a retry): `PATCH` the contact and consent fields, never the owner;
- found with another external id (same person): `PATCH` only `Campaign_Detail__c` and the four
  consent fields, so first-touch identity and `LeadSource` stay (spec §6.8).
`Do_Not_Call__c` is never written; if it is true on the matched Lead the inbox row gets
`needs_review = true`.

## Consequences
- Idempotent without upsert: a crash after create is healed on retry because the lookup finds the
  Lead by `External_Id__c`. If two workers race, the unique `External_Id__c` makes one `POST` fail
  with `DUPLICATE_VALUE`, which is retryable; the retry then finds the winner.
- Two API calls per lead (query + write) instead of one; fine for the Developer Edition budget.
- Phone matching is an exact string match on E.164. A Lead typed by hand in another format is not
  found and would be duplicated; normalizing existing data is a data-quality task, not solved here.
- Routing assigns an owner only when creating; existing Leads keep theirs.
- The Lead's address fields (`State`, `PostalCode`) are **not written**. Found in the live check: the
  Salesforce Integration license cannot see them and `Integration_API` cannot be granted field
  permissions on them ("Invalid field permission"). The state stays in Postgres, where routing reads
  it. Revisit with custom `State_Code__c` / `Postal_Code__c` fields if reps need the address.

## Note: the org's duplicate rule

Salesforce's standard Lead duplicate rule is fuzzy (similar name + company) and rejects creates with
`DUPLICATES_DETECTED`. Found in the live check: two different people named "Jane Doe" with Company
"Unknown" collided. Our lookup (external id, phone, email) is the dedupe authority, so `createLead` sends
`Sforce-Duplicate-Rule-Header: allowSave=true`. Cost: a fuzzy duplicate the org would have flagged is now
created; reps can still see it in the org's duplicate reports.
