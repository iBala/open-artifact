---
title: RFC / design doc
category: product
description: A proposal for comment, with alternatives and a decision date
icon: 📝
fields:
  - title: Title | Move forecasting to an event-driven pipeline
  - author: Author | Jordan Lee
  - reviewers: Reviewers | Maya Chen, Ravi Kumar
  - decide_by: Decide by | 15 January 2027
---
# RFC: {{title}}

**Author:** {{author}} · **Reviewers:** {{reviewers}} · **Decide by:** {{decide_by}} · **Status:** Open for comment

## Summary

Forecasts are rebuilt once a night for every store. This RFC proposes rebuilding a store's forecast when its sales data arrives, so forecasts are fresher and the nightly job stops being a single point of failure.

## Background

The nightly job now takes 40 minutes and grows with every store we add. When it fails, every store opens without a forecast.

## Proposal

Each store's data upload publishes an event. A worker picks it up, rebuilds that store's forecast, and stores the result. A daily check flags any store whose forecast is more than 26 hours old.

## Alternatives considered

| Option | For | Against |
| --- | --- | --- |
| Keep the nightly job, add retries | Smallest change | Still one job for all stores |
| Shard the nightly job by region | Limits the blast radius | Still runs once a day |
| **Event-driven, per store** | Fresh forecasts, isolated failures | New queue to run and monitor |

## Risks

- A burst of uploads could queue many rebuilds at once; we would cap concurrency.
- Monitoring changes from "did the job run?" to "is every store fresh?".

## Rollout

1. Run both systems side by side for two weeks and compare results.
2. Switch stores over by region.
3. Turn off the nightly job.

## Questions for reviewers

- [ ] Is a 26-hour freshness alert the right threshold?
- [ ] Should failed rebuilds page someone or wait for working hours?
