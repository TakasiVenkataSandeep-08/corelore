---
type: API Endpoint
title: Outbound Webhooks
description: Event notifications Acme sends to customer endpoints.
tags: [product, external]
timestamp: 2026-06-20T00:00:00Z
---

# Delivery
At-least-once with exponential backoff over 24 hours; consumers must be idempotent. Signatures use HMAC-SHA256 with the per-endpoint secret.

# Failure handling
After 24 hours of failures an endpoint is auto-disabled and the account owner is emailed. Re-enable from the dashboard; missed events are replayable for 7 days.
