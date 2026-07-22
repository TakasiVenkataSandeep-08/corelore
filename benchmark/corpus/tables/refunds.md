---
type: BigQuery Table
title: Refunds
description: Refund and chargeback events, one row per adjustment.
tags: [finance]
timestamp: 2026-06-20T00:00:00Z
---

# Schema
| Column | Type | Description |
|---|---|---|
| refund_id | STRING | Primary key |
| order_id | STRING | FK to [orders](/tables/orders.md) |
| amount_usd | NUMERIC | Positive number, subtract from revenue |
| reason | STRING | requested, chargeback, fraud |
| refunded_at | TIMESTAMP | |

# Metric impact
Revenue metrics differ in how they treat these rows: [LTV](/metrics/ltv-90d.md) subtracts them, while [NRR](/metrics/nrr.md) ignores one-time refunds by definition. Always check the metric page before assuming.
