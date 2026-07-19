---
type: Playbook
title: Schema Migration Checklist
description: Required steps before altering a production table schema.
tags: [process]
timestamp: 2026-06-20T00:00:00Z
---

# Steps
1. Open an RFC and tag downstream owners listed in the table's doc page.
2. Dual-write for at least one week; compare row counts and checksums.
3. Update the table's knowledge page and its metric dependents in the same PR — stale docs are treated as a launch blocker.
4. Announce the cutover date in #data-announce with a 5-business-day notice.
