---
type: Metric
title: Monthly Active Users (MAU)
description: Distinct customers with a qualifying session in the calendar month.
tags: [kpi, engagement]
timestamp: 2026-06-20T00:00:00Z
---

# Definition
Distinct customer_id in [sessions](/tables/sessions.md) with duration over 10 seconds in the month. Bot-classified device_class values are excluded.

# Reporting
Board deck uses the calendar-month figure; product dashboards use rolling 30 days. The two intentionally differ — do not "fix" one to match the other.
