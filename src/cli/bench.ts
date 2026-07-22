import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { LocalEmbedder } from '../core/dense.js';
import { Index } from '../core/index.js';
import { CrossEncoderReranker } from '../core/rerank.js';
import type { Reranker } from '../core/rerank.js';

interface EvalQuestion {
  q: string;
  gold: string[];
  cat: 'lookup' | 'multihop' | 'global';
}

interface CategorySummary {
  fail_pct: number;
  recall_pct: number;
  lookup_fail: number;
  multihop_fail: number;
  global_fail: number;
  p50_ms: number;
}

export interface BenchOptions {
  corpus: string;
  evals: string;
  assert: boolean;
  out: string;
  modelDir?: string;
  rerank: boolean;
}

// Thresholds from benchmark/BENCHMARK.md — never edit corpus/evals to make these pass.
const HARD_FLOOR_FAIL_PCT = 16.7;
const TARGET_FAIL_PCT = 13.9;
// Recorded M1 result (CHANGELOG 2026-07-19): the M4+ assert bar per BENCHMARK.md.
const M1_RECORDED = { overall: 13.9, multihop: 44.4 };
const P50_BUDGET_MS = 800;

const round1 = (x: number): number => Math.round(x * 10) / 10;

export async function runBench(opts: BenchOptions): Promise<number> {
  if (!existsSync(opts.corpus) || !existsSync(opts.evals)) {
    throw new Error(
      `corelore: bench needs the benchmark fixtures (${opts.corpus}, ${opts.evals}) which ship in the source repo, not the npm package — clone the repo and run \`npm run bench\` from its root.`,
    );
  }
  const evals = JSON.parse(readFileSync(opts.evals, 'utf8')) as EvalQuestion[];
  const embedder = new LocalEmbedder(opts.modelDir);
  const index = await Index.build(opts.corpus, embedder);
  const reranker: Reranker | null = opts.rerank ? new CrossEncoderReranker() : null;
  if (reranker) await reranker.score('warmup', ['warmup text']); // load model outside timings

  const all: { ok: boolean; rec: number }[] = [];
  const byCat = new Map<string, { ok: boolean; rec: number }[]>();
  const detail: object[] = [];
  const timings: number[] = [];

  for (const e of evals) {
    const t0 = performance.now();
    const retrieved = (await index.retrieve(e.q, reranker)).slice(0, 5);
    timings.push(performance.now() - t0);
    const foundDocs: string[] = [];
    for (const r of retrieved) {
      if (!foundDocs.includes(r.chunk.doc)) foundDocs.push(r.chunk.doc);
    }
    const ok = e.gold.every((g) => foundDocs.includes(g));
    const rec = e.gold.filter((g) => foundDocs.includes(g)).length / e.gold.length;
    all.push({ ok, rec });
    const bucket = byCat.get(e.cat) ?? [];
    bucket.push({ ok, rec });
    byCat.set(e.cat, bucket);
    detail.push({ q: e.q, cat: e.cat, gold: e.gold, allrecall: ok, recall: Math.round(rec * 100) / 100, docs: foundDocs });
  }

  const failPct = (rows: { ok: boolean }[]): number =>
    rows.length === 0 ? NaN : 100 * (1 - rows.filter((r) => r.ok).length / rows.length);
  const sorted = [...timings].sort((a, b) => a - b);
  const p50 = round1(sorted[Math.floor(sorted.length / 2)] ?? 0);
  const summary: CategorySummary = {
    fail_pct: round1(failPct(all)),
    recall_pct: round1((100 * all.reduce((s, r) => s + r.rec, 0)) / all.length),
    lookup_fail: round1(failPct(byCat.get('lookup') ?? [])),
    multihop_fail: round1(failPct(byCat.get('multihop') ?? [])),
    global_fail: round1(failPct(byCat.get('global') ?? [])),
    p50_ms: p50,
  };

  const label = opts.rerank ? 'D + rerank (default)' : 'D structured-hybrid';
  const hdr = `${'condition'.padEnd(22)} ${'fail%'.padStart(6)} ${'recall'.padStart(7)} | ${'lookup fail%'.padStart(13)} ${'multihop fail%'.padStart(15)} ${'global fail%'.padStart(13)} | ${'p50 ms'.padStart(7)}`;
  console.log(`\n${evals.length} questions | top-5 chunks | pool 20/20 | RRF k=60${opts.rerank ? ' | cross-encoder rerank' : ''}\n`);
  console.log(hdr);
  console.log('-'.repeat(hdr.length));
  console.log(
    `${label.padEnd(22)} ${summary.fail_pct.toFixed(1).padStart(6)} ${(summary.recall_pct.toFixed(1) + '%').padStart(7)} | ${summary.lookup_fail.toFixed(1).padStart(13)} ${summary.multihop_fail.toFixed(1).padStart(15)} ${summary.global_fail.toFixed(1).padStart(13)} | ${summary.p50_ms.toFixed(1).padStart(7)}`,
  );
  console.log(
    `${'(oracle baseline)'.padEnd(22)} ${'13.9'.padStart(6)} ${'93.5%'.padStart(7)} | ${'0.0'.padStart(13)} ${'44.4'.padStart(15)} ${'33.3'.padStart(13)} |       -`,
  );

  writeFileSync(opts.out, JSON.stringify({ summary: { [label]: summary }, detail }, null, 1));
  console.log(`\nSaved ${opts.out}`);

  if (opts.assert) {
    const failures: string[] = [];
    if (summary.lookup_fail !== 0) {
      failures.push(`lookup fail% ${summary.lookup_fail} != 0.0`);
    }
    if (opts.rerank) {
      // M4+ bar: no regression vs the recorded M1 result (BENCHMARK.md §Thresholds).
      if (summary.fail_pct > M1_RECORDED.overall) {
        failures.push(`overall fail% ${summary.fail_pct} > recorded M1 ${M1_RECORDED.overall}`);
      }
      if (summary.multihop_fail > M1_RECORDED.multihop) {
        failures.push(`multihop fail% ${summary.multihop_fail} > recorded M1 ${M1_RECORDED.multihop}`);
      }
      if (summary.p50_ms >= P50_BUDGET_MS) {
        failures.push(`p50 ${summary.p50_ms}ms >= budget ${P50_BUDGET_MS}ms`);
      }
    } else if (summary.fail_pct > HARD_FLOOR_FAIL_PCT) {
      failures.push(`overall fail% ${summary.fail_pct} > hard floor ${HARD_FLOOR_FAIL_PCT}`);
    }
    if (failures.length > 0) {
      console.error(`corelore bench --assert FAILED: ${failures.join('; ')}`);
      return 1;
    }
    const vsTarget =
      summary.fail_pct <= TARGET_FAIL_PCT ? 'meets target' : `above target ${TARGET_FAIL_PCT} (within bounds)`;
    console.log(`corelore bench --assert OK (${vsTarget}; p50 ${summary.p50_ms}ms)`);
  }
  return 0;
}
