---
title: Technical design doc
category: engineering
description: Context, design, data model, rollout and risks
icon: 🛠️
popular: 6
fields:
  - system: System | Order approval service
  - author: Author | Jordan Lee
---
# Technical design: {{system}}

**Author:** {{author}} · **Status:** In review · **Updated:** {{today}}

## Context

Store managers will approve orders from their phones. Today orders are approved in the web app, which writes straight to the orders database. We need an API the mobile app can call, with offline support and safe handling of two people approving at once.

## Goals

- Approval takes under 300 ms at the 95th percentile.
- An order is never sent twice.

## Design

The mobile app calls `POST /orders/{id}/approve` with the version of the order it last saw. The service checks the version, marks the order approved, and puts a "send order" job on the queue in the same transaction.

```ts
await db.transaction(async (tx) => {
  const order = await tx.orders.lock(id);
  if (order.version !== seenVersion) throw new Conflict(order);
  await tx.orders.approve(id, userId);
  await tx.jobs.enqueue('send-order', { id });
});
```

## Data model

| Table | Change |
| --- | --- |
| orders | Add `approved_by`, `approved_at` and `version` |
| jobs | No change |

## Failure modes

| Failure | Effect | Handling |
| --- | --- | --- |
| Phone offline | Approval delayed | Queued on the phone, sent on reconnect |
| Two approvals | Conflict | Second caller sees who approved |
| Supplier email fails | Order not sent | Job retries with backoff for 24 hours |

## Rollout

Behind a flag, five stores first, then all stores over two weeks.

## Open questions

- [ ] Do we need an audit log beyond `approved_by`?
