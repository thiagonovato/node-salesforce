# TCPA compliance in this project

> Engineering notes, not legal advice. Real programs are reviewed by counsel.

## The law in one paragraph

The **Telephone Consumer Protection Act** (US, 1991) restricts marketing calls and texts.
Calls/texts using an autodialer or prerecorded/artificial voice to a cell phone require the
consumer's **prior express written consent** for marketing. Numbers on the National Do Not Call
Registry or the company's internal DNC list must not be called for marketing. Calls are limited
to **8am–9pm in the consumer's local time**. Statutory damages are **$500 per violation,
up to $1,500 if willful**, and class actions are common. For a company running dialers on
purchased leads, compliance is an engineering requirement, not a legal footnote.

Industry practice: consent is captured on the form with clear disclosure, and evidence is
stored (often as a TrustedForm or Jornaya certificate) so the company can prove it later.

Regulatory note: the FCC's 2023 "one-to-one consent" rule (consent valid for one seller at a
time) was vacated by the 11th Circuit in January 2025. Verify current status before relying on it.

## What the service enforces

| Rule | Where | Behavior |
|---|---|---|
| Consent present (given, text, timestamp, IP, page URL) | API TCPA gate | Missing → `422`, never sent to Salesforce |
| Valid US phone | API TCPA gate | Normalized to E.164; invalid → `422` |
| Not on DNC | API TCPA gate (`dnc_numbers`) | On list → `422` |
| Evidence kept | `consent_records` (insert-only) | Every attempt stored with decision and reason |
| CRM reflects consent | Lead fields `TCPA_Consent__c`, `Consent_*` | Synced with the lead |
| No consent ⇒ do not call | Flow `Lead_Consent_Guard` | Sets `Do_Not_Call__c = true` (custom: this org hides the standard field, ADR 0005) |
| Speed-to-lead only when consented | Flow `Lead_Speed_To_Lead` | Task created only if consent is true |

## Not enforced here (documented gaps)

- **Calling hours by time zone**: belongs to the dialer integration. Future: derive time zone
  from postal code and block outside 8am–9pm.
- **National DNC registry lookup**: a seeded table stands in for a real scrub service.
- **Consent revocation** ("stop calling me" by any reasonable means): future endpoint that flips
  `Do_Not_Call__c` in Salesforce and records the revocation.
- **Retention policy** for consent evidence (commonly kept 5 years, matching the 4-year statute
  of limitations plus margin).

## Answering a complaint

See [runbook](runbook.md#tcpa-complaint): pull the `consent_records` row(s) for the phone number,
including text shown, timestamp, IP, page URL and certificate URL.
