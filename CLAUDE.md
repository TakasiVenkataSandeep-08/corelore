# Corelore — contributor guide (for humans and agents)

Point Corelore at any folder of markdown → agents get accurate, cited, freshness-aware answers over MCP.

## Commands
- `npm run build` — tsup build
- `npm test` — vitest unit tests (no network, no model download)
- `npm run test:integration` — real-model tests (downloads the embedding model once)
- `npm run lint` / `npm run typecheck`
- `npm run bench` — index `benchmark/corpus`, run `benchmark/evals.json`, print fail%/recall by category. `-- --assert` exits non-zero on threshold breach (thresholds in `benchmark/BENCHMARK.md`).
- `node dist/cli.js eval <dir>` — golden-question tests over a knowledge folder (deterministic; see README).

## Hard rules
1. **Metadata-aware citations**: every returned chunk carries `doc`, `heading`, `status`, `age/verified_at`, `owner` (when present). `status: deprecated` content is flagged in-band and rank-penalized — never silently served, never silently dropped.
2. **Local by default**: on-device BGE-small-en-v1.5 embeddings via transformers.js. No network calls at query time.
3. **Zero new files in the user's folder**: all cache lives in `~/.cache/corelore/`.
4. **Benchmark integrity**: `npm run bench -- --assert` must pass before merging engine changes. NEVER modify `benchmark/corpus` or `benchmark/evals.json` to make a number pass (see BENCHMARK.md).
5. **Telemetry is opt-in, content-free, and off by default** (`TELEMETRY.md`).

## Code style
- TypeScript strict; ESM; no default exports; small modules under `src/core|serve|status|telemetry|cli`.
- Errors fail loud with actionable messages (`corelore: could not parse frontmatter in <file>: <reason>`).
- Tests colocated `*.test.ts`; unit tests never download models (the embedder is an injected interface).
