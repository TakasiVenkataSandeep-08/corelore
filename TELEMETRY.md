# TELEMETRY.md — what Corelore collects (and what it never does)

## Principles
- **Default OFF.** Nothing is recorded until you run `corelore telemetry on`.
- **Content-free, always.** No document content, no file paths, no query text, no titles — ever. The event schema is validated in tests and rejects unknown fields, and leak tests grep every event for planted content markers.
- **Locally auditable.** Every event is appended to `~/.cache/corelore/telemetry.jsonl` so you can inspect exactly what would be sent.
- **Nothing is transmitted today.** The uploader ships disabled; if it is ever enabled, it will be opt-in and this document will describe the endpoint first.
- Anonymous install id = a random UUID minted at first opt-in. `bundle_id` = a truncated hash of (install id + corpus path) computed on your machine — the path itself never appears in any event.

## Event schema (v1)
Envelope: `{v, ts, install_id, bundle_id, os, node, corelore_version, event, props}`

| event | props |
|---|---|
| `install_activated` | `{}` |
| `index_built` | `{docs, tokens_est, ms, cache_hit}` |
| `query` | `{type: lookup\|multihop\|global, latency_ms, k, deprecated_flag_shown, rerank}` |
| `status_run` | `{stale, broken_links, orphans}` |
| `telemetry_toggled` | `{enabled}` |

`query.type` is a local heuristic classification of the question's *shape* — the question text itself is never recorded.

## Verify it yourself
```bash
corelore telemetry on
corelore ask ./docs "anything sensitive here"
cat ~/.cache/corelore/telemetry.jsonl   # your words appear nowhere
corelore telemetry off
```
