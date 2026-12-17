# Incident: checkout latency

## Summary

Checkout p95 latency rose from 400 ms to 4.2 s for 38 minutes.

## Timeline

- **14:02** Alert fires on p95 latency
- **14:09** On-call joins
- **14:31** Rollback of `cart-service@2.14.0`
- **14:40** Latency back to normal

## Root cause

A missing index on `orders.created_at` made the new query scan the table.

## Follow-ups

- [ ] Add the index
- [ ] Add a query-plan check to CI
