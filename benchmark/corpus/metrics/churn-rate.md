---
type: Metric
title: Churn Rate
description: Percentage of subscribed customers who cancel in a month.
tags: [kpi, revenue]
timestamp: 2026-06-20T00:00:00Z
---

# Definition
Customers whose last subscription in a group reaches cancelled_at within the month, divided by customers active at month start. Source: [subscriptions](/tables/subscriptions.md).

# Exclusions
Downgrades are not churn (the group survives). Payment-failure cancellations are counted only after the 14-day dunning window expires. Test accounts excluded.

# Gotcha
Because plan changes close rows, naive row-level queries overstate this figure by roughly 3x. Use the group-collapsed view.
