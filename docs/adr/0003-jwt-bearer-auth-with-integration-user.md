# 0003. Salesforce auth via OAuth 2.0 JWT Bearer and a dedicated integration user

- Status: Accepted
- Date: 2026-12-01

## Context
The service authenticates to Salesforce without a human present. Options: username-password
flow, refresh token from a one-time web login, or JWT Bearer.

## Decision
JWT Bearer with an External Client App (or Connected App), a certificate whose private key
stays in the secret store, and a dedicated user on the Salesforce Integration license with a
least-privilege permission set (`Integration_API`).

## Consequences
- No passwords stored; username-password flow is legacy and blocked by default in new orgs.
- Access is auditable to one user and revocable by removing the permission set.
- Certificate expiry must be tracked (runbook).
