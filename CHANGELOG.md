# Changelog

## [0.1.0] — 2026-07-19
Initial release.

### Added
- `corelore eval <dir>` — deterministic golden-question tests for your knowledge folder (`evals/*.yaml`, `- q: ... cites: [...]`). A question passes iff every cited doc appears in the production top-k. CI-friendly exit codes; `--update-baseline` writes `evals/baseline.json` (explicit, the only write into your folder) and later runs report "newly failing since baseline."
- `corelore serve <dir>` — zero-config MCP server (stdio) over any markdown folder. Tools: `search_knowledge`, `get_concept`, `list_map`. Every citation carries doc, heading, status, date/age, and owner; `status: deprecated` content is flagged in-band (machine-readable + ⚠) and rank-penalized ×0.5, never dropped. Malformed frontmatter degrades gracefully (doc served, warning logged).
- `corelore ask <dir> "<question>"` — the same engine from the terminal.
- `corelore status <dir>` — stale docs (`review_after`/`verified_at`, file-mtime >180d fallback), broken links (root-absolute, relative, case-insensitive wikilinks), orphans, deprecated-but-still-linked. Report-only exit 0; `--strict` exits 1.
- `corelore telemetry on|off|status` — opt-in, content-free, default OFF, locally auditable JSONL; uploader disabled (see TELEMETRY.md).
- Retrieval engine: heading-scoped chunks + frontmatter breadcrumbs, in-house Okapi BM25, local BGE-small-en-v1.5 embeddings (transformers.js), RRF k=60, cross-encoder reranker (`--no-rerank` opt-out). Content-hash index cache in `~/.cache/corelore/`; no network at query time; `CORELORE_OFFLINE=1` supported after first model download.
- Reproducible benchmark in-repo (30-doc corpus, 36 gold questions, Python reference implementation): **8.3% fail / 96.3% recall / lookup 0.0 / multihop 22.2 / p50 ~150ms** vs 22.2% fail for naive dense RAG.
- `scripts/fresh-install-test.sh` — packs, installs into a clean dir, serves, and asserts a cited MCP answer.
