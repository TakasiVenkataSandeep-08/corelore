---
type: Metric
title: LTV 90d
description: Cumulative net revenue per customer over the first 90 days.
tags: [kpi, growth]
timestamp: 2026-06-20T00:00:00Z
---

# Definition
Sum of order totals from [orders](/tables/orders.md) minus adjustments from [refunds](/tables/refunds.md), grouped by customer, windowed to 90 days from first order.

# Exclusions
Cancelled orders and fraud-reason refund reversals beyond the captured amount. Shipping charges are included; taxes are not.
