---
type: BigQuery Table
title: Orders
description: One row per completed customer order across all channels.
tags: [sales, orders, core]
timestamp: 2026-06-20T00:00:00Z
---

# Overview
This is the canonical source for order data. It replaced the legacy pipeline in March 2026 and is the only table the analytics team should query for new work.

# Schema
| Column | Type | Description |
|---|---|---|
| order_id | STRING | Globally unique order identifier |
| customer_id | STRING | FK to [customers](/tables/customers.md) |
| total_usd | NUMERIC | Order total in USD, pre-refund |
| status | STRING | placed, shipped, cancelled |
| placed_at | TIMESTAMP | Submission time (UTC) |

# Freshness
It is loaded every 15 minutes by the ingestion job. It carries a 30-minute freshness SLA; when it lags beyond that, the on-call alert fires. See the [freshness runbook](/runbooks/freshness-alert.md).

# Joins
Join to [customers](/tables/customers.md) via customer_id. Refund adjustments live in [refunds](/tables/refunds.md) and are NOT reflected in total_usd.
