# 0001. Integration logic runs in a Node service, not inside Salesforce

- Status: Accepted
- Date: 2026-12-01

## Context
Leads arrive from ad platforms and landing pages; calls from call tracking. We could receive
them directly in Salesforce (Apex `@RestResource` on a public Site) or in an external service.

## Decision
A Node/TypeScript service receives all external traffic and owns compliance evidence,
retries and reporting. Salesforce holds CRM records and in-org automation (Flows, Apex).

## Consequences
- The org is never exposed publicly; inbound spikes don't consume governor limits.
- Consent evidence is independent of the CRM (survives CRM data changes).
- One more service to run, monitor and secure.
