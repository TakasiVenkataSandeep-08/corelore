---
type: BigQuery Table
title: Sessions
description: Modeled user sessions derived from the raw event stream.
tags: [events, modeled]
timestamp: 2026-06-20T00:00:00Z
---

# Overview
Built nightly from [events_raw](/tables/events_raw.md) with a 30-minute inactivity cutoff. Unlike the raw table, it is retained for 3 years, making it the correct source for long-range engagement analysis.

# Schema highlights
session_id, customer_id, started_at, duration_sec, pageviews, device_class.

# Feeds
Primary input to [MAU](/metrics/mau.md) and [activation rate](/metrics/activation-rate.md).
