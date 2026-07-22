---
type: API Endpoint
title: API Rate Limits
description: Global and per-endpoint request limits for the public API.
tags: [product, external]
timestamp: 2026-06-20T00:00:00Z
---

# Defaults
Standard plans: 100 requests/second sustained, burst 200. Enterprise plans: 1,000 rps sustained, negotiated burst. The orders list endpoint is additionally capped at 20 rps per token because of its query cost.

# Responses
Exceeding a limit returns 429 with a Retry-After header. Sustained abuse triggers a 15-minute token cooldown.
