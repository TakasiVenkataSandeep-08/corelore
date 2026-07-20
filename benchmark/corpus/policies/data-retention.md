---
type: Policy
title: Data Retention Policy
description: How long each class of data is kept, and why.
tags: [compliance]
timestamp: 2026-06-20T00:00:00Z
---

# Schedule
| Class | Retention | Notes |
|---|---|---|
| Raw events | 90 days | auto-delete, see [events_raw](/tables/events_raw.md) |
| Modeled analytics tables | 3 years | includes [sessions](/tables/sessions.md) |
| Financial records | 7 years | statutory requirement |
| Support transcripts | 2 years | |

# Rationale
The 90-day raw window balances replay needs against storage cost and GDPR minimization. Extensions require a DPO-approved exception recorded in the compliance log.
