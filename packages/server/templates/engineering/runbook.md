---
title: Runbook
category: engineering
description: Step-by-step response to an alert, for whoever is on call
icon: 📟
fields:
  - alert: Alert | Order queue backing up
  - service: Service | order-sender
  - owner: Owning team | Platform
---
# Runbook: {{alert}}

**Service:** {{service}} · **Owner:** {{owner}} · **Last reviewed:** {{today}}

## What the alert means

More than 500 orders have been waiting to send for over 10 minutes. Stores will not receive their deliveries on time if this lasts more than two hours.

## First five minutes

1. Acknowledge the alert so the team knows someone is on it.
2. Open the queue dashboard and check whether the queue is growing or shrinking.
3. Check the status pages of our email provider and the supplier portals.

## Diagnose

| Symptom | Likely cause | Go to |
| --- | --- | --- |
| Errors from the email provider | Provider outage | Step A |
| Workers not running | Crash loop after deploy | Step B |
| Workers running, queue still growing | Traffic spike | Step C |

## Fix

**A. Provider outage.** Nothing to do but wait; orders retry automatically. Post an update in the incidents channel every 30 minutes.

**B. Crash loop.** Roll back the last deploy:

```sh
deploy rollback order-sender
```

**C. Traffic spike.** Add workers:

```sh
scale order-sender --workers 8
```

## Escalate

If the queue is still growing after 30 minutes, page the Platform lead.
