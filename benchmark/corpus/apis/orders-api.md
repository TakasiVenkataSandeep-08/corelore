---
type: API Endpoint
title: Orders API
description: Public REST API for order creation and lookup.
tags: [product, external]
timestamp: 2026-06-20T00:00:00Z
---

# Endpoints
POST /orders creates; GET /orders/{id} retrieves; GET /orders lists with cursor pagination.

# Limits
Subject to the global [rate limits](/apis/rate-limits.md). Idempotency keys are required on POST and are honored for 24 hours.

# Data flow
Writes land in the operational store and reach the analytics [orders](/tables/orders.md) table within the 15-minute load cycle.
