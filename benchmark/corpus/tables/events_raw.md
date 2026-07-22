---
type: BigQuery Table
title: Events Raw
description: Unprocessed product event stream landed from Kafka.
tags: [events, raw]
timestamp: 2026-06-20T00:00:00Z
---

# Overview
Append-only landing zone for client and server events. Schema is loose by design; downstream models normalize it.

# Volume and cost
Roughly 40M rows/day. It is the single largest storage line item; see the [warehouse cost runbook](/runbooks/warehouse-cost-spike.md) before adding new event types.

# Retention
Rows older than 90 days are automatically deleted per the [data retention policy](/policies/data-retention.md). If you need history beyond that window, use the modeled sessions table instead.
