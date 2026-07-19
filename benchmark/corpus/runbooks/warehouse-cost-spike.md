---
type: Playbook
title: Warehouse Cost Spike
description: Diagnosing a sudden increase in BigQuery spend.
tags: [cost, oncall]
timestamp: 2026-06-20T00:00:00Z
---

# First checks
1. The cost dashboard, broken down by project and table.
2. Nine times out of ten the culprit is an unpartitioned scan against [events_raw](/tables/events_raw.md) — check the top queries by bytes billed.

# Remediation
Add partition filters, or move the workload to the modeled [sessions](/tables/sessions.md) table. Recurring offenders get a slot reservation review. Escalate to the platform lead if daily spend exceeds twice the 30-day median.
