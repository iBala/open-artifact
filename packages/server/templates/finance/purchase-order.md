---
title: Purchase order
category: finance
description: What you are ordering, from whom, and where it should go
icon: 📦
layout: page
header_style: modern
header_name: {{company}}
footer: {{company}} · {{po_number}}
fields:
  - company: Your company | Harbour & Co. Ltd
  - supplier: Supplier | Greenfield Packaging Ltd
  - po_number: PO number | PO-7781
  - deliver_to: Deliver to | Unit 4, Wharf Road Trading Estate, Leeds LS1 2AB
  - deliver_by: Deliver by | 20 January 2027
  - approver: Approved by | Ada Okafor, Finance
---
# Purchase order {{po_number}}

| Buyer | Supplier | Date |
| --- | --- | --- |
| {{company}} | {{supplier}} | {{today}} |

## Order

| Code | Item | Qty | Unit price | Total |
| --- | --- | ---: | ---: | ---: |
| GP-110 | Recycled kraft box, medium | 2,000 | £0.42 | £840.00 |
| GP-114 | Recycled kraft box, large | 1,000 | £0.58 | £580.00 |
| GP-201 | Paper tape, 50 m roll | 120 | £2.10 | £252.00 |
| | | | **Total (excl. VAT)** | **£1,672.00** |

## Delivery

- **Deliver to:** {{deliver_to}}
- **Deliver by:** {{deliver_by}}
- Deliveries accepted Monday to Friday, 8am to 4pm.

## Terms

Payment 30 days from receipt of a correct invoice quoting {{po_number}}. Goods that do not match this order will be returned at the supplier's cost.

**Approved by:** {{approver}}
