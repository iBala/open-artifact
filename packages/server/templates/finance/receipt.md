---
title: Receipt
category: finance
description: Proof of payment with what was bought and how it was paid
icon: ✅
layout: page
header_style: modern
header_name: {{company}}
footer: {{company}} · issued {{today}}
fields:
  - company: Your company | Northwind Labs Ltd
  - customer: Customer | Harbour & Co. Ltd
  - receipt_number: Receipt number | R-2026-0098
  - paid_on: Paid on | 15 December 2026
  - method: Payment method | Bank transfer
---
# Receipt {{receipt_number}}

**{{company}}** received payment from **{{customer}}** on {{paid_on}}.

| Item | Amount |
| --- | ---: |
| Invoice INV-2026-0142 — forecasting pilot | £7,200.00 |
| VAT (20%) | £1,440.00 |
| **Total paid** | **£8,640.00** |

**Paid by:** {{method}}

**Balance outstanding:** £0.00

Thank you for your payment. Keep this receipt for your records.
