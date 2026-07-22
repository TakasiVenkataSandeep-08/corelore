---
type: Playbook
title: On-call Escalation Path
description: Who gets paged, in what order, for data platform incidents.
tags: [oncall]
timestamp: 2026-06-20T00:00:00Z
---

# Path
Primary on-call (PagerDuty) → secondary after 15 minutes unacknowledged → engineering manager after 30. Source-system failures go to the partner integrations team instead of the pipeline rotation.

# Channels
All incidents get a thread in #data-incidents. SEV-1 additionally opens a bridge call and notifies the VP of Data per the [severity policy](/policies/incident-severity.md).
