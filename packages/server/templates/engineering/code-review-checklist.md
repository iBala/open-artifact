---
title: Code review checklist
category: engineering
description: What reviewers check before approving a change
icon: 🔎
fields:
  - team: Team | Platform
---
# Code review checklist — {{team}}

Use this as a guide, not a gate. A good review is kind, specific and quick.

## Does it work?

- [ ] The change does what its description says
- [ ] Tests cover the new behaviour, including the failure paths
- [ ] Edge cases are handled: empty input, very large input, concurrent requests

## Is it safe?

- [ ] No secrets in the code or logs
- [ ] User input is validated and escaped
- [ ] Access checks are in place for every new endpoint
- [ ] Database migrations are reversible or clearly one-way

## Is it clear?

- [ ] Names say what things are
- [ ] Comments explain why, not what
- [ ] The change is small enough to understand in one sitting

## Will it run well?

- [ ] No queries inside loops
- [ ] New queries have the indexes they need
- [ ] Failures are logged with enough context to debug

## Before merging

- [ ] CI is green
- [ ] Release notes updated if customers will notice
