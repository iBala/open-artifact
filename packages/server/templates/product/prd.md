---
title: PRD
category: product
description: Problem, goals and requirements
icon: 🚀
popular: 3
fields:
  - product: Product or feature | Smart Reorder
  - owner: Owner | Priya Nair
  - status: Status | Draft
  - summary: One-line summary | Predict each product's reorder point and draft the purchase order for one-tap approval.
---
# {{product}}

**Owner:** {{owner}} · **Status:** {{status}} · **Updated:** {{today}}

> **Summary.** {{summary}}

## Problem

Store managers spend about four hours a week deciding what to reorder, mostly from memory and a walk round the shelves. They over-order slow lines and run out of fast ones: in our interviews, 9 of 12 managers said they had run out of a top-ten product in the past month.

## Goals

1. Cut the time spent on reordering to under 30 minutes a week.
2. Reduce stock-outs on the top 50 products by half.
3. Keep waste on chilled products at or below today's level.

## Non-goals

- Automatic ordering without a person approving it.
- Supplier negotiation or price comparison.

## Users

| User | What they need |
| --- | --- |
| Store manager | A short list of what to order, with the reason for each |
| Area manager | To see which stores are at risk of running out |
| Finance | Orders that stay within each store's weekly budget |

## Requirements

| # | Requirement | Priority |
| --- | --- | --- |
| R1 | Calculate a reorder point for every product, nightly | Must |
| R2 | Draft one purchase order per supplier | Must |
| R3 | Approve, edit or reject an order from a phone | Must |
| R4 | Explain each suggested quantity in one sentence | Should |
| R5 | Warn when an order would exceed the weekly budget | Should |
| R6 | Learn from quantities managers change | Could |

## Success measures

- Median weekly time on reordering, from the in-app timer.
- Stock-outs on the top 50 products, from daily stock counts.
- Waste on chilled products, from the waste log.

## Open questions

- [ ] Do suppliers accept orders by email, or do we need their portals?
- [ ] How do we handle promotions the forecast has not seen before?
- [ ] Who approves when the store manager is on leave?

## Timeline

| Milestone | Date |
| --- | --- |
| Design review | 10 January |
| Pilot in 5 stores | 14 February |
| All stores | 4 April |
