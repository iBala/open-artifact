## Supplier API

Send one request per supplier:

```json
{
  "supplier_id": "sup_oatly_eu",
  "lines": [{ "sku": "OAT-1L", "qty": 48 }]
}
```

Then poll:

```bash
curl -s https://api.example.com/v1/orders/ord_123 | jq .status
```

```
plain fence with no language
  keeps indentation
```

Inline `code` and `more code` sit in a sentence.
