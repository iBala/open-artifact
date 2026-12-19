---
title: Invoice
category: finance
description: Line items, tax and payment terms
icon: 🧾
layout: page
popular: 2
header_style: modern
header_name: {{company}}
header_details: {{company_address}}\nVAT {{vat_number}}
footer: {{company}} · {{company_address}} · VAT {{vat_number}}
fields:
  - company: Your company | Northwind Labs Ltd
  - company_address: Your address | 12 Harbour Street, Bristol BS1 4QA
  - vat_number: VAT number | GB 123 4567 89
  - client: Client | Harbour & Co. Ltd
  - client_address: Client's address | 4 Wharf Road, Leeds LS1 2AB
  - invoice_number: Invoice number | INV-2026-0142
  - due_date: Due date | 16 January 2027
  - bank: Bank details | Clearwater Bank · Sort code 04-00-04 · Account 12345678
---
# Invoice {{invoice_number}}

| Issued | Due | Amount due |
| --- | --- | --- |
| {{today}} | {{due_date}} | **£8,640.00** |

| From | Bill to |
| --- | --- |
| **{{company}}** | **{{client}}** |
| {{company_address}} | {{client_address}} |
| VAT {{vat_number}} | |

## Items

| Description | Qty | Unit price | Amount |
| --- | ---: | ---: | ---: |
| Demand forecasting pilot — 8 weeks, 12 stores | 1 | £5,400.00 | £5,400.00 |
| Store onboarding and training — half day per store | 12 | £100.00 | £1,200.00 |
| Priority support — monthly, 4-hour response | 3 | £200.00 | £600.00 |
| | | **Subtotal** | £7,200.00 |
| | | **VAT (20%)** | £1,440.00 |
| | | **Total** | **£8,640.00** |

## Payment

Please pay within 30 days, quoting **{{invoice_number}}** as the reference.

{{bank}}

Questions about this invoice? Reply to the email it came with and we will answer within one working day.
