import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LocalEmbedder } from '../core/dense.js';
import { Index } from '../core/index.js';
import { CrossEncoderReranker } from '../core/rerank.js';
import { searchWithMetadata } from '../serve/format.js';
import { loadGoldens, provenanceSummary } from '../eval/schema.js';
import type { GoldenQuestion } from '../eval/schema.js';
import type { Embedder } from '../core/types.js';
import type { Reranker } from '../core/rerank.js';

/**
 * corelore eval (deterministic core, ADR-011): golden questions from
 * evals/*.yaml; a question PASSES iff every doc in `cites` appears among the
 * docs of the production top-k. The opt-in Grounded Accuracy layer (M8) is
 * additive and never changes these results.
 */

export interface EvalCaseResult {
  q: string;
  pass: boolean;
  expected: string[];
  got: string[];
}

interface Baseline {
  version: number;
  updated: string;
  results: { q: string; pass: boolean }[];
  /** v2 (additive): grounded verdicts so "newly failing" diffs work across cold caches. */
  grounded?: { q: string; correct: string; grounded: boolean; chunkSetHash: string }[];
}

export interface EvalOptions {
  evals?: string;
  baseline?: string;
  updateBaseline?: boolean;
  rerank?: boolean;
  modelDir?: string;
  grounded?: boolean;
  llm?: string;
  llmModel?: string;
  llmBaseUrl?: string;
  llmKeyEnv?: string;
  judgeModel?: string;
  groundedGate?: number;
  audit?: number;
  yes?: boolean;
  /** 'github' emits ::error/::notice workflow annotations on newly-failing questions. */
  format?: 'text' | 'github';
  /** Write a shields.io endpoint JSON here; refuses below the human-review floor. */
  badge?: string;
  /** Warn (or fail, with strict) when the corpus/toolchain drifts from corelore.lock. */
  checkLock?: boolean;
  strict?: boolean;
}

export interface EvalDeps {
  embedder?: Embedder;
  reranker?: Reranker | null;
  log?: (m: string) => void;
  complete?: import('../eval/llm.js').CompleteFn;
  judgeComplete?: import('../eval/llm.js').CompleteFn;
  confirm?: (prompt: string) => Promise<boolean>;
}

export type { GoldenQuestion };
export { loadGoldens };

export async function runEval(dir: string, opts: EvalOptions = {}, deps: EvalDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const t0 = Date.now();
  const goldens = loadGoldens(dir, opts.evals, deps.log ?? console.error);

  let lockDriftFailed = false;
  if (opts.checkLock) {
    const { checkLock } = await import('./lock.js');
    const drift = checkLock(dir);
    if (drift === null) {
      log('corelore: no corelore.lock to check against — run `corelore lock <dir>` to create one');
    } else if (!drift.matches) {
      log(`⚠ lock drift — these eval results are not comparable to the locked baseline:`);
      for (const r of drift.reasons) log(`  • ${r}`);
      if (opts.strict) lockDriftFailed = true;
    }
  }
  const embedder = deps.embedder ?? new LocalEmbedder(opts.modelDir);
  const reranker =
    deps.reranker !== undefined ? deps.reranker : opts.rerank === false ? null : new CrossEncoderReranker();
  const index = await Index.build(dir, embedder);

  const results: EvalCaseResult[] = [];
  for (const g of goldens) {
    const cited = await searchWithMetadata(index, g.q, g.k ?? 5, new Date(), reranker);
    const got: string[] = [];
    for (const c of cited) if (!got.includes(c.doc)) got.push(c.doc);
    const pass = g.cites.every((doc) => got.includes(doc));
    results.push({ q: g.q, pass, expected: g.cites, got });
  }

  const passed = results.filter((r) => r.pass).length;
  const gh = opts.format === 'github';
  for (const r of results) {
    log(`${r.pass ? '✓' : '✗'} ${r.q}`);
    if (!r.pass) {
      log(`    expected cites: ${r.expected.join(', ')}`);
      log(`    got:            ${r.got.join(', ') || '(nothing)'}`);
      if (gh) {
        log(`::error title=corelore eval::"${r.q}" — expected ${r.expected.join(', ')}, got ${r.got.join(', ') || 'nothing'}`);
      }
    }
  }

  // Diff vs baseline (committed by the team via --update-baseline; CI compares).
  const baselinePath = opts.baseline ?? path.join(dir, 'evals', 'baseline.json');
  let baselineNote = 'no baseline';
  if (existsSync(baselinePath) && !opts.updateBaseline) {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
    const prev = new Map(baseline.results.map((r) => [r.q, r.pass]));
    const newlyFailing = results.filter((r) => !r.pass && prev.get(r.q) === true);
    const newlyPassing = results.filter((r) => r.pass && prev.get(r.q) === false);
    const untracked = results.filter((r) => !prev.has(r.q));
    baselineNote = `baseline ${baseline.results.filter((r) => r.pass).length}/${baseline.results.length}`;
    if (newlyFailing.length > 0) {
      log(`\n⚠ ${newlyFailing.length} newly failing since baseline (${baseline.updated}):`);
      for (const r of newlyFailing) log(`  ✗ ${r.q}`);
    }
    if (newlyPassing.length > 0) log(`\n${newlyPassing.length} newly passing since baseline.`);
    if (untracked.length > 0) log(`${untracked.length} question(s) not in baseline.`);
  }

  const prov = provenanceSummary(goldens);
  log(`\ncorelore eval: ${passed}/${results.length} passing (${baselineNote}) · ${prov.line}`);
  if (prov.floorNote) log(prov.floorNote);

  // ---- Grounded Accuracy (M8, opt-in; never blends with deterministic results) ----
  let groundedGateFailed = false;
  let groundedForBaseline: Baseline['grounded'];
  if (opts.grounded) {
    const { runGrounded, formatGroundedReport } = await import('../eval/grounded/run.js');
    const report = await runGrounded(
      index,
      goldens,
      reranker,
      {
        llm: opts.llm,
        llmModel: opts.llmModel,
        llmBaseUrl: opts.llmBaseUrl,
        llmKeyEnv: opts.llmKeyEnv,
        judgeModel: opts.judgeModel,
        gate: opts.groundedGate,
        audit: opts.audit,
        yes: opts.yes,
      },
      { complete: deps.complete, judgeComplete: deps.judgeComplete, log, confirm: deps.confirm },
    );
    log(`\n${formatGroundedReport(report)}`);
    groundedGateFailed = report.gateFailed;
    if (groundedGateFailed) {
      log(`corelore: --grounded-gate ${opts.groundedGate}% not met (${report.accuracy}%)`);
    }
    groundedForBaseline = report.results
      .filter((r) => r.status === 'judged')
      .map((r) => ({ q: r.q, correct: r.correct ?? 'no', grounded: r.grounded ?? false, chunkSetHash: r.chunkSetHash }));

    // Grounded baseline diff (v2): newly failing vs the committed baseline.
    if (existsSync(baselinePath) && !opts.updateBaseline) {
      const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline;
      if (baseline.grounded) {
        const prev = new Map(baseline.grounded.map((g) => [g.q, g.correct === 'yes' && g.grounded]));
        const newlyFailing = groundedForBaseline.filter(
          (r) => !(r.correct === 'yes' && r.grounded) && prev.get(r.q) === true,
        );
        if (newlyFailing.length > 0) {
          log(`\n⚠ grounded: ${newlyFailing.length} newly failing since baseline:`);
          for (const r of newlyFailing) log(`  ✗ ${r.q}`);
        }
      }
    }
  }

  if (opts.updateBaseline) {
    // The ONLY write into the user's folder, behind an explicit flag (ADR-011).
    mkdirSync(path.dirname(baselinePath), { recursive: true });
    const baseline: Baseline = {
      version: groundedForBaseline ? 2 : 1,
      updated: new Date().toISOString().slice(0, 10),
      results: results.map((r) => ({ q: r.q, pass: r.pass })),
      ...(groundedForBaseline ? { grounded: groundedForBaseline } : {}),
    };
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 1) + '\n');
    log(`baseline written to ${baselinePath} — commit it so CI can diff against it`);
  }

  // Earned badge (M9): refuses below the human-review floor / with unapproved synthetic.
  if (opts.badge) {
    const { writeBadge } = await import('../eval/badge.js');
    writeBadge(opts.badge, { goldens, passed, total: results.length, log });
  }

  if (!deps.embedder) {
    // Only emit from real CLI runs (tests inject an embedder), content-free.
    const { Telemetry } = await import('../telemetry/telemetry.js');
    new Telemetry().emit(
      'eval_run',
      { questions: results.length, passed, grounded: opts.grounded === true, ms: Date.now() - t0 },
      dir,
    );
  }

  const deterministicFailed = passed !== results.length;
  return deterministicFailed || groundedGateFailed || lockDriftFailed ? 1 : 0;
}
