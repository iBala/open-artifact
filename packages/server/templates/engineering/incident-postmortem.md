---
title: Incident postmortem
category: engineering
description: Timeline, impact, causes and blameless follow-ups
icon: 🔥
popular: 7
fields:
  - incident: Incident | Checkout latency
  - severity: Severity | SEV-2
  - author: Author | Jordan Lee
  - incident_date: Date of incident | 9 December 2026
---
# Postmortem: {{incident}}

**Severity:** {{severity}} · **Date:** {{incident_date}} · **Author:** {{author}} · **Status:** Resolved

## Summary

For 43 minutes, checkout requests took up to 12 seconds instead of under one. About 1,900 customers were affected and an estimated 210 orders were abandoned.

## Timeline (UTC)

| Time | Event |
| --- | --- |
| 14:02 | Deploy of the pricing service begins |
| 14:09 | Checkout latency alert fires |
| 14:15 | On-call engineer starts investigating |
| 14:31 | Slow query on the discounts table identified |
| 14:38 | Deploy rolled back |
| 14:45 | Latency back to normal |

## Impact

- 43 minutes of degraded checkout.
- No data was lost and no customer was charged twice.

## Root cause

The new release added a query on the discounts table without an index on `store_id`. Under peak load every checkout waited on this query.

## What went well

- The alert fired within seven minutes.
- Rollback took seven minutes and worked first time.

## What could have gone better

- The slow query was not caught in staging, which has far less data than production.
- It took 16 minutes to find the right dashboard.

## Follow-ups

- [ ] Add the missing index (owner: Jordan, due 16 Dec)
- [ ] Run new queries against a production-sized copy in CI (owner: Maya, due 13 Jan)
- [ ] Link the checkout alert to its dashboard (owner: Ravi, due 20 Dec)
