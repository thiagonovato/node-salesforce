# Glossary

| Term | Meaning |
|---|---|
| **Apex** | Salesforce's server-side language (Java-like). Runs inside the org: triggers, classes, async jobs. Needs ≥75% test coverage to deploy to production. |
| **Bulk API 2.0** | Asynchronous Salesforce API for large data volumes via CSV jobs. Few API calls for many records. |
| **Closed loop / offline conversion** | Sending "this lead became a sale" back to the ad platform so it optimizes for revenue, not form fills. |
| **Connected App / External Client App** | Salesforce configuration that lets an external system authenticate via OAuth. |
| **Cost per lead (CPL)** | Ad spend ÷ leads received for a source/period. |
| **DNC** | Do Not Call list: national registry and the company's internal list. |
| **E.164** | International phone format, e.g. `+19415551234`. |
| **External ID** | Salesforce field marked as an external key, enabling **upsert** (insert or update) without knowing the Salesforce Id. |
| **Flow** | Salesforce low-code automation built by admins (record-triggered, scheduled, screen flows). |
| **Governor limits** | Per-transaction and per-day resource limits Salesforce enforces (SOQL queries, DML rows, API calls). |
| **HMAC** | Signature of the request body with a shared secret; proves the webhook came from a known sender. |
| **Idempotency** | Processing the same request twice has the same effect as once. Essential for webhooks, which are retried. |
| **JWT Bearer flow** | OAuth flow where a server signs a token with its private key to act as a pre-authorized user. No passwords, no browser. |
| **Lead conversion** | Salesforce action turning a qualified Lead into Account + Contact + (optional) Opportunity. |
| **Named Credential** | Salesforce config holding a callout URL and its auth, so Apex never hardcodes endpoints or secrets. |
| **Outbox pattern** | Write the work to your own DB first, return success, deliver to the external system asynchronously with retries. |
| **Queueable** | Async Apex job; can make callouts (`Database.AllowsCallouts`). |
| **ROI** | Revenue attributed to a source ÷ spend on that source. |
| **Round-robin routing** | Assigning leads to reps in rotation. |
| **SOQL** | Salesforce Object Query Language. SQL-like, read-only, queries objects and relationships, no `SELECT *`. |
| **Speed to lead** | Time between lead submission and first contact; minutes matter for conversion. |
| **TCPA** | Telephone Consumer Protection Act. See [tcpa.md](tcpa.md). |
| **TrustedForm / Jornaya** | Third-party services that certify a consumer saw and accepted consent language on a form. |
