---
type: Playbook
title: GDPR Deletion Request
description: End-to-end handling of a right-to-erasure request.
tags: [compliance, privacy]
timestamp: 2026-06-20T00:00:00Z
---

# SLA
Requests must complete within 30 days of receipt. The clock starts at ticket creation, not verification.

# Steps
1. Verify requester identity via the support tooling.
2. Run the erasure job, which removes the customer row from [customers](/tables/customers.md) and tombstones foreign keys in fact tables.
3. Raw events in [events_raw](/tables/events_raw.md) age out automatically within the 90-day window and are certified as such in the response.
4. Record completion in the compliance log.
