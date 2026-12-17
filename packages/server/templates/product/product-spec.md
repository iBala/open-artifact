---
title: Product spec
category: product
description: How a feature behaves, screen by screen, with edge cases
icon: 📐
fields:
  - feature: Feature | Order approval on mobile
  - owner: Owner | Priya Nair
---
# {{feature}}

**Owner:** {{owner}} · **Updated:** {{today}}

## Overview

A store manager receives a drafted order as a notification, reviews it on their phone, and approves it in under a minute.

## User flow

1. A notification arrives at 7am: "3 orders ready to approve".
2. Tapping it opens the list of orders, one per supplier.
3. Each order shows the products, suggested quantities and the reason for each.
4. The manager can change a quantity, remove a line, or approve the whole order.
5. On approval the order is sent and the manager sees when it is due to arrive.

## Screens

### Order list

| Element | Behaviour |
| --- | --- |
| Supplier name | Bold, with the delivery day beneath |
| Total | Shown in the store's currency, including VAT |
| Status | Waiting, Approved or Sent |

### Order detail

- Lines are sorted by urgency: products that will run out first come first.
- Changing a quantity updates the total immediately.
- "Why this quantity?" opens a one-sentence explanation.

## Edge cases

- **Offline:** approvals are queued and sent when the phone reconnects; the order shows "Will send when online".
- **Two managers approve the same order:** the first wins; the second sees who approved it and when.
- **Supplier closed:** the order is held and the manager is told the next delivery day.

## Analytics

- Time from notification to approval.
- Share of lines changed before approval.

## Out of scope

Editing supplier details and creating orders from scratch.
