---
type: Playbook
title: Payment Webhook Outage
description: What to do when processor webhooks back up and payments under-report.
tags: [oncall, finance]
timestamp: 2026-06-20T00:00:00Z
---

# Symptom
[payments](/tables/payments.md) row volume drops while order volume holds. Finance dashboards show revenue dipping with no product cause.

# Steps
1. Check the webhook consumer lag metric.
2. If the processor status page shows degradation, this is external: post in #finance-data and set expectations; do not page.
3. If internal, restart the consumer, then run the reconciliation job which re-pulls missed transactions for the affected window.

# Severity
Treat as SEV-2 if the gap exceeds 4 hours before month-end close, otherwise SEV-3. See [incident severity](/policies/incident-severity.md).
