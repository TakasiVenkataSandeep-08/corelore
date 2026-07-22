---
type: Policy
title: PII Handling Standard
description: Classification and masking rules for personal data in the warehouse.
tags: [compliance, privacy]
timestamp: 2026-06-20T00:00:00Z
---

# Classification
Email, name, phone, and IP address are PII. They may exist unmasked only in production datasets tagged pii=true.

# Masking
Non-production environments receive deterministic masking so joins still work. The [customers](/tables/customers.md) email column is the canonical example.

# Access
Unmasked reads require the pii-reader role granted per [access control](/policies/access-control.md), reviewed quarterly.
