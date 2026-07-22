---
type: BigQuery Table
title: Payments
description: Settled payment transactions from the payment processor.
tags: [revenue, finance]
timestamp: 2026-06-20T00:00:00Z
---

# Schema
| Column | Type | Description |
|---|---|---|
| payment_id | STRING | Processor transaction id |
| order_id | STRING | FK to [orders](/tables/orders.md) |
| amount_usd | NUMERIC | Captured amount |
| method | STRING | card, ach, wallet |
| settled_at | TIMESTAMP | Settlement time |

# Webhook dependency
Rows arrive via the processor webhook. If the webhook backlog grows, this table silently under-reports revenue; the symptom and fix are described in the [payment webhook outage runbook](/runbooks/payment-webhook-outage.md).
