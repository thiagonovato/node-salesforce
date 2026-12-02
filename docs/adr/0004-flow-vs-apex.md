# 0004. When to use Flow vs. Apex vs. the Node service

- Status: Accepted
- Date: 2026-12-01

## Decision
- **Flow:** simple record automation that ops/admins may change (consent guard, speed-to-lead Task).
- **Apex:** needs callouts, bulk-safe complex logic, or automated tests (Closed Won → conversion callout).
- **Node service:** anything that talks to external systems, stores compliance evidence,
  or does heavy processing/reporting.

## Consequences
- Admins can adjust business rules without a code deploy where it is safe.
- Logic is split across three places; this ADR and the README table are the map.
