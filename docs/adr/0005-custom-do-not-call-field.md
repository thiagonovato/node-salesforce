# 0005. Custom `Do_Not_Call__c` instead of the standard `DoNotCall`

- Status: Accepted
- Date: 2026-12-02

## Context
The spec (§6.6) has `Lead_Consent_Guard` set the standard `Lead.DoNotCall`. The Developer
Edition org created for this project has no `DoNotCall` or `HasOptedOutOfEmail` on Lead or
Contact (it exposes `IndividualId` instead: privacy data lives on the Individual object).
A first run of the flow check failed to compile for that reason.

## Decision
Add a custom checkbox `Lead.Do_Not_Call__c` (default false) and use it everywhere the spec
said `DoNotCall`: the guard Flow, `Integration_API`, and the dedupe rule "never clear
automatically". Add a `Lead_Consent_Admin` permission set so human users can see the
consent fields (deploying a custom field gives no field access to anyone by default).

## Consequences
- Works in any org, standard field or not; behavior and tests are identical.
- Salesforce's built-in "do not call" features (list-view filters, dialer integrations that
  read `DoNotCall`) will not see this flag. A real dialer integration must read
  `Do_Not_Call__c` or sync it to the Individual object; noted in `docs/tcpa.md`.
- Revisit if the org later exposes the standard field.

## Note: `/limits` is blocked for the integration user
Found while checking `/health` live: the Salesforce Integration license gets
`API_DISABLED_FOR_ORG` from `/services/data/vXX/limits` (the admin gets it fine). Instead of
widening `Integration_API`, `/health` reads `Sforce-Limit-Info` from a cheap REST response.
