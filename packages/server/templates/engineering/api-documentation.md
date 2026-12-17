---
title: API documentation
category: engineering
description: Authentication, endpoints, examples and errors
icon: 🔌
fields:
  - api: API name | Orders API
  - base_url: Base URL | https://api.northwind.example/v1
---
# {{api}}

All requests go to `{{base_url}}` over HTTPS and return JSON.

## Authentication

Send your API key in the `Authorization` header:

```http
Authorization: Bearer sk_live_...
```

Keys are created in Settings → API keys. Keep them secret; anyone with a key can act as your account.

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/orders` | Lists orders, newest first |
| GET | `/orders/{id}` | Gets one order |
| POST | `/orders/{id}/approve` | Approves a drafted order |

### Approve an order

```http
POST /orders/ord_123/approve
Content-Type: application/json

{ "version": 4 }
```

Response:

```json
{ "id": "ord_123", "status": "approved", "approved_at": "2026-12-17T09:12:00Z" }
```

## Errors

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `unauthenticated` | Missing or invalid API key |
| 404 | `not_found` | No such order, or not yours |
| 409 | `conflict` | The order changed since you read it; read it again |
| 429 | `rate_limited` | More than 100 requests a minute |

## Changelog

- **{{today}}** — First version.
