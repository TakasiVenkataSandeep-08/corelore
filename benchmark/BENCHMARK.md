# BENCHMARK.md — the regression target

## What this is
30-doc "Acme Analytics" internal KB (OKF-style frontmatter) seeded with 5 documented retrieval traps + 36 gold-labeled questions (24 lookup / 9 multihop / 3 global). Methodology: 4-condition retrieval experiment (naive dense / naive BM25 / naive hybrid / structured hybrid); reproduce with the reference implementation below. Small-n warning: 1 multihop question = 11.1pp; treat category deltas of one question as noise.

## Baseline to beat (Python oracle, condition D)
| overall fail% | recall | lookup fail% | multihop fail% | global fail% |
|---|---|---|---|---|
| **13.9** | 93.5% | 0.0 | 44.4 | 33.3 |
Reproduce: `python3 benchmark/reference/corelore_proto.py experiment benchmark/corpus benchmark/evals.json` (needs `pip install rank_bm25 fastembed`).

## Metric definition (implement exactly)
Top-5 chunks by the production pipeline → deduped parent docs in rank order → a question PASSES iff ALL its gold docs appear. fail% = 100 × (1 − pass/36). recall = mean fraction of gold docs found.

## Thresholds (`npm run bench -- --assert`)
- M1+: overall fail% ≤ 16.7 (hard floor) with 13.9 as the target; lookup fail% = 0.0
- M4+: overall fail% ≤ recorded M1 result; multihop fail% ≤ recorded M1 result

## Parity rules (deviations here explain 90% of mystery gaps)
1. Model `BAAI/bge-small-en-v1.5`, raw text, NO `query:`/`passage:` prefixes, vectors L2-normalized, cosine = dot.
2. Tokenizer: lowercase, matches of `/[a-z0-9]+/g`.
3. Chunker: split body on H1–H3 headings; pre-first-heading text = "Overview" chunk; index text = `[{title} | {type}] {description} > {heading}: {text}`; display text = raw.
4. RRF k=60 over top-20 dense + top-20 BM25.
5. Frontmatter: naive `---` block, `key: value` lines (oracle `parse()` is the reference for edge behavior).

## Integrity rules (binding)
- NEVER edit `corpus/` or `evals.json` to make a number pass.
- Corpus/eval ADDITIONS are welcome (new traps, partner-derived questions) as new files + an ADR; baseline table must then be re-derived by re-running the oracle and recorded in CHANGELOG.
- If TS beats the oracle, celebrate — then verify it isn't a metric bug before believing it.

## Appendix: `corelore status` on this corpus (M3, recorded 2026-07-19)
`node dist/cli.js status benchmark/corpus` reports **30 docs checked, 9 finding(s)** and exits 0 (report-only; `--strict` exits 1):
- **Stale (0)** — corpus docs carry `timestamp` (not `verified_at`/`review_after`) frontmatter, so staleness falls back to file mtime, which is checkout-fresh.
- **Orphans (8)** — `apis/auth-api.md`, `apis/orders-api.md`, `apis/webhooks.md`, `metrics/cac.md`, `policies/vendor-approval.md`, `runbooks/gdpr-deletion.md`, `runbooks/oncall-escalation.md`, `runbooks/schema-migration.md`: no inbound links from any other doc. Genuine graph property of the corpus, not a parser bug — these docs are referenced by the eval questions, not by other docs.
- **Deprecated but still linked (1)** — `tables/orders_legacy.md` is linked from `policies/access-control.md`. A real hygiene finding: the trap doc is reachable from live policy.
These findings are informational; they do not affect the retrieval benchmark and the corpus must not be "fixed" (integrity rules above).
