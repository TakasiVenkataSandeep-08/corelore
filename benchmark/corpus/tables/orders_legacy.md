---
type: BigQuery Table
title: Orders (Legacy)
description: Deprecated pre-2026 order table. Do not use for new work.
tags: [sales, deprecated]
status: deprecated
timestamp: 2026-06-20T00:00:00Z
---

# Overview
This table served order data until March 2026. It remains readable for historical audits but receives no new rows and its totals use the old EUR-first currency convention.

# Why deprecated
Currency normalization bugs and a duplicate-row incident in Q4 2025. All dashboards were migrated to [orders](/tables/orders.md).

# Access
Read access requires the historical-audit role from [access control](/policies/access-control.md). It is scheduled for archival to cold storage in December 2026.
