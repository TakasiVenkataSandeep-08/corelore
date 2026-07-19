import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { LocalEmbedder } from '../core/dense.js';
import { Index } from '../core/index.js';
import { CrossEncoderReranker } from '../core/rerank.js';
import { searchWithMetadata } from '../serve/format.js';
import type { Embedder } from '../core/types.js';
import type { Reranker } from '../core/rerank.js';

/**
 * corelore eval v0 (ADR-011): deterministic golden-question tests for a
 * knowledge folder. Hand-written `evals/*.yaml`; a question PASSES iff every
 * doc in `cites` appears among the docs of the production top-k. No LLM judge,
 * no synthetic generation — those are Phase 1 proper.
 */

export interface GoldenQuestion {
  q: string;
  cites: string[];
  k?: number;
}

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
}

export interface EvalOptions {
  evals?: string;
  baseline?: string;
  updateBaseline?: boolean;
  rerank?: boolean;
  modelDir?: string;
}

export interface EvalDeps {
  embedder?: Embedder;
  reranker?: Reranker | null;
  log?: (m: string) => void;
}

export function loadGoldens(dir: string, evalsPath?: string): GoldenQuestion[] {
  const source = evalsPath ?? path.join(dir, 'evals');
  const files: string[] = [];
  if (existsSync(source) && !source.endsWith('.yaml') && !source.endsWith('.yml')) {
    files.push(
      ...readdirSync(source)
        .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
        .sort()
        .map((f) => path.join(source, f)),
    );
  } else if (existsSync(source)) {
    files.push(source);
  }
  if (files.length === 0) {
    throw new Error(
      `corelore: no golden questions found — expected ${path.join(dir, 'evals')}/*.yaml (or pass --evals <file>). ` +
        'Format: "- q: <question>\\n  cites: [doc/path.md, ...]"',
    );
  }
  const goldens: GoldenQuestion[] = [];
  for (const f of files) {
    let parsed: unknown;
    try {
      parsed = parse(readFileSync(f, 'utf8'));
    } catch (err) {
      throw new Error(
        `corelore: could not parse ${f}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`corelore: ${f} must be a YAML list of {q, cites} entries`);
    }
    for (const [i, entry] of parsed.entries()) {
      const e = entry as Partial<GoldenQuestion>;
      if (typeof e.q !== 'string' || !Array.isArray(e.cites) || e.cites.length === 0) {
        throw new Error(`corelore: ${f} entry ${i + 1} is invalid — need "q" (string) and "cites" (non-empty list)`);
      }
      goldens.push({ q: e.q, cites: e.cites.map(String), k: typeof e.k === 'number' ? e.k : undefined });
    }
  }
  return goldens;
}

export async function runEval(dir: string, opts: EvalOptions = {}, deps: EvalDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const goldens = loadGoldens(dir, opts.evals);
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
  for (const r of results) {
    log(`${r.pass ? '✓' : '✗'} ${r.q}`);
    if (!r.pass) {
      log(`    expected cites: ${r.expected.join(', ')}`);
      log(`    got:            ${r.got.join(', ') || '(nothing)'}`);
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

  log(`\ncorelore eval: ${passed}/${results.length} passing (${baselineNote})`);

  if (opts.updateBaseline) {
    // The ONLY write into the user's folder, behind an explicit flag (ADR-011).
    mkdirSync(path.dirname(baselinePath), { recursive: true });
    const baseline: Baseline = {
      version: 1,
      updated: new Date().toISOString().slice(0, 10),
      results: results.map((r) => ({ q: r.q, pass: r.pass })),
    };
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 1) + '\n');
    log(`baseline written to ${baselinePath} — commit it so CI can diff against it`);
  }

  return passed === results.length ? 0 : 1;
}
