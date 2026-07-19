# Contributing to Corelore

Thanks for considering it. Ground rules are short:

## Setup

```bash
git clone https://github.com/TakasiVenkataSandeep-08/corelore && cd corelore
npm ci
npm run build && npm test          # unit tests — fast, no model downloads
npm run test:integration           # real-model tests (downloads ~130MB once)
npm run bench -- --assert          # the retrieval benchmark must stay green
```

## The two rules that are non-negotiable

1. **The benchmark is a contract.** `npm run bench -- --assert` must pass before any engine change merges. NEVER modify `benchmark/corpus/` or `benchmark/evals.json` to make a number pass — see [benchmark/BENCHMARK.md](benchmark/BENCHMARK.md) for the integrity rules. Corpus/eval *additions* (new traps, new questions) are welcome; the baseline then gets re-derived and recorded in the CHANGELOG.
2. **Citations never lie silently.** Every returned chunk carries its metadata; deprecated/stale content is flagged in-band and down-weighted, never dropped, never served clean. Changes that weaken this are rejected regardless of benchmark numbers.

## Style

TypeScript strict, ESM, no default exports. Errors fail loud with actionable messages prefixed `corelore:`. Tests are colocated (`*.test.ts`); unit tests must never download models (inject the `Embedder` interface — see `src/core/index.test.ts` for the pattern).

## Pull requests

Keep PRs to one concern. Include tests for behavior changes. `npm test && npm run lint && npm run typecheck` green before pushing; CI runs the same.
