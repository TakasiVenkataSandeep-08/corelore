---
type: Playbook
title: Freshness Alert — Orders Pipeline
description: Triage steps when the orders table breaches its freshness SLA.
tags: [oncall, incident]
timestamp: 2026-06-20T00:00:00Z
---

# Trigger
Fires when [orders](/tables/orders.md) lags more than 30 minutes behind expected load time.

# Steps
1. Check the ingestion job dashboard for failed runs.
2. Verify the source system API is responding.
3. If it is a source-side failure, page the partner integrations team in #data-incidents and open a SEV-3 per the [severity policy](/policies/incident-severity.md).
4. If it is an internal transform failure, escalate through PagerDuty to the pipeline on-call and treat as SEV-2 during business hours.

# After
Backfill with the standard replay job; verify row counts against the processor's daily total.
