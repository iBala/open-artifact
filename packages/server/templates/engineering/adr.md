---
title: Architecture decision record
category: engineering
description: One decision, its context and its consequences
icon: 🧭
fields:
  - number: ADR number | 014
  - decision: Decision | Use SQLite with a single writer for the order service
  - deciders: Decided by | Jordan Lee, Maya Chen
---
# ADR {{number}}: {{decision}}

**Date:** {{today}} · **Status:** Accepted · **Deciders:** {{deciders}}

## Context

The order service handles about 20 writes a second at peak and needs to run in every region with minimal operations work. Our team is small and has no database administrator.

## Decision

We will store orders in SQLite, one database per region, with a single writer process and regular backups to object storage.

## Consequences

**Good**

- No database server to run, patch or pay for.
- Fast reads and simple local development.

**Bad**

- Writes are limited to one process; we must keep transactions short.
- Moving to a client–server database later will take work.

## Alternatives considered

- **Managed PostgreSQL:** more headroom, but higher cost and another service to monitor.
- **A document database:** no clear benefit for our relational data.
