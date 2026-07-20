---
type: Metric
title: Net Revenue Retention (NRR)
description: Revenue retained from an existing cohort including expansion, measured monthly.
tags: [kpi, revenue]
timestamp: 2026-06-20T00:00:00Z
---

# Definition
For a cohort of customers active 12 months ago: current MRR divided by MRR 12 months ago, expressed as a percentage. Computed from [subscriptions](/tables/subscriptions.md) collapsed by subscription_group_id.

# Exclusions
The calculation excludes one-time refunds and usage credits entirely, and customers flagged as test accounts. Enterprise pilot accounts under 90 days old are also excluded — a frequent source of confusion when reconciling with Finance's number, which includes them.

# Owner
Finance analytics guild. Canonical query lives in the metrics repo.
