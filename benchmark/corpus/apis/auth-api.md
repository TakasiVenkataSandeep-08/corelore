---
type: API Endpoint
title: Auth API
description: Token issuance and validation for internal service-to-service calls.
tags: [platform]
timestamp: 2026-06-20T00:00:00Z
---

# Endpoints
POST /v2/token issues a JWT valid for 15 minutes. POST /v2/introspect validates one.

# Notes
Tokens are scoped; the data-read scope covers warehouse query proxies. Rotation of signing keys happens quarterly and is announced in #platform. Legacy /v1/token was removed in May 2026 — see [deprecations](/apis/deprecations.md).
