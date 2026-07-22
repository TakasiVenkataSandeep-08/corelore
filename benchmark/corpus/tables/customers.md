---
type: BigQuery Table
title: Customers
description: Customer master data, one row per account.
tags: [core, identity]
timestamp: 2026-06-20T00:00:00Z
---

# Schema
| Column | Type | Description |
|---|---|---|
| customer_id | STRING | Primary key |
| email | STRING | Primary email |
| segment | STRING | smb, mid, enterprise |
| created_at | TIMESTAMP | Account creation |

# PII handling
The email column is classified as PII. In non-production environments it is masked per the [PII policy](/policies/pii-handling.md). Access to unmasked values requires the pii-reader role.

# Joins
Most fact tables join here on customer_id, including [orders](/tables/orders.md) and [subscriptions](/tables/subscriptions.md).
