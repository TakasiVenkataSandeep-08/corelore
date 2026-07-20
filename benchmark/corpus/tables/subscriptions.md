---
type: BigQuery Table
title: Subscriptions
description: Active and historical subscription records for recurring plans.
tags: [revenue, core]
timestamp: 2026-06-20T00:00:00Z
---

# Schema
| Column | Type | Description |
|---|---|---|
| subscription_id | STRING | Primary key |
| customer_id | STRING | FK to [customers](/tables/customers.md) |
| mrr_usd | NUMERIC | Monthly recurring revenue at current term |
| started_at | TIMESTAMP | Term start |
| cancelled_at | TIMESTAMP | Null while active |

# Notes
Plan changes create a new row and close the previous one; the pair shares subscription_group_id. Downgrades therefore appear as a cancellation plus a new start — metric authors must collapse by group, not by row. This table feeds [NRR](/metrics/nrr.md) and [churn rate](/metrics/churn-rate.md).
