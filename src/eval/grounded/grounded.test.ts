import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tokenize } from '../../core/bm25.js';
import { normalizeVec } from '../../core/dense.js';
import { Index } from '../../core/index.js';
import { runEval } from '../../cli/eval.js';
import { ANS_SYSTEM_PROMPT, validateAnswer } from './answer.js';
import { JUDGE_SYSTEM_PROMPT, validateVerdict } from './judge.js';
import { auditSample, chunkSetHash, runGrounded } from './run.js';
import type { CompleteFn } from '../llm.js';
import type { Embedder } from '../../core/types.js';
import type { CitedChunk } from '../../serve/format.js';

class HashEmbedder implements Embedder {
  readonly id = 'hash-embedder-for-tests';
  embed(texts: string[]): Promise<Float32Array[]> {
    return Promise.resolve(
      texts.map((t) => {
        const v = new Float32Array(64).fill(1e-6);
        for (const tok of tokenize(t)) {
          const h = createHash('sha256').update(tok).digest();
          const slot = (h[0] ?? 0) % 64;
          v[slot] = (v[slot] ?? 0) + 1;
        }
        return normalizeVec(v);
      }),
    );
  }
}

let dir: string;
let cache: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-grounded-'));
  cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-grounded-cache-'));
  process.env['CORELORE_CACHE_DIR'] = cache;
  writeFileSync(
    path.join(dir, 'fruit.md'),
    '---\ntitle: Fruit\n---\n# Apples\napples are red sweet orchard fruit grown on trees',
  );
  mkdirSync(path.join(dir, 'evals'));
  writeFileSync(
    path.join(dir, 'evals', 'core.yaml'),
    '- q: what color are the apples?\n  cites: [fruit.md]\n  answer: Apples are red.\n',
  );
});

afterEach(() => {
  delete process.env['CORELORE_CACHE_DIR'];
  rmSync(dir, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

const answerJson = JSON.stringify({ answerable: true, answer: 'The apples are red.', citations: ['fruit.md'] });
const verdictJson = (correct: string, grounded: boolean) =>
  JSON.stringify({ claims: [{ claim: 'apples are red', supported_by: 'fruit.md' }], unsupported_claims: [], correct, grounded });

const mkComplete = (responses: string[]): { fn: CompleteFn; tracker: { calls: number } } => {
  const tracker = { calls: 0 };
  const fn: CompleteFn = async () => {
    const text = responses[Math.min(tracker.calls, responses.length - 1)]!;
    tracker.calls++;
    return { text, usage: { input: 1, output: 1 } };
  };
  return { fn, tracker };
};

describe('validators', () => {
  it('answer citations must come from the provided chunk paths', () => {
    const errs = validateAnswer(
      { answerable: true, answer: 'x', citations: ['ghost.md'] },
      new Set(['fruit.md']),
    );
    expect(Array.isArray(errs)).toBe(true);
  });

  it('verdict enums enforced', () => {
    expect(Array.isArray(validateVerdict({ claims: [], unsupported_claims: [], correct: 'maybe', grounded: true }))).toBe(true);
    expect(validateVerdict({ claims: [], unsupported_claims: [], correct: 'yes', grounded: true })).toMatchObject({ correct: 'yes' });
  });

  it('judge prompt is blinded — no mention of what produced the answer', () => {
    expect(JUDGE_SYSTEM_PROMPT.toLowerCase()).not.toMatch(/llama|gpt|claude|nim|ollama/);
    expect(JUDGE_SYSTEM_PROMPT).toContain('not told what produced the answer');
    expect(ANS_SYSTEM_PROMPT).toContain('ONLY');
  });
});

describe('chunkSetHash + auditSample determinism', () => {
  const chunk = (doc: string, text: string): CitedChunk => ({ doc, heading: 'H', text, score: 1, deprecated: false });

  it('hash is order-independent and content-sensitive', () => {
    const a = [chunk('a.md', 'one'), chunk('b.md', 'two')];
    const b = [chunk('b.md', 'two'), chunk('a.md', 'one')];
    expect(chunkSetHash(5, a)).toBe(chunkSetHash(5, b));
    expect(chunkSetHash(5, a)).not.toBe(chunkSetHash(5, [chunk('a.md', 'CHANGED'), chunk('b.md', 'two')]));
    expect(chunkSetHash(5, a)).not.toBe(chunkSetHash(3, a));
  });

  it('audit sample is stable for a given suite', () => {
    const results = Array.from({ length: 10 }, (_, i) => ({ q: `q${i}` }));
    expect(auditSample(results, 3)).toEqual(auditSample(results, 3));
    expect(auditSample(results, 0)).toEqual([]);
  });
});

describe('runGrounded', () => {
  const build = () => Index.build(dir, new HashEmbedder(), () => {});

  it('judges, computes the metric, and caches — second run makes ZERO calls', async () => {
    const index = await build();
    const goldens = [{ q: 'what color are the apples?', cites: ['fruit.md'], answer: 'Apples are red.' }];
    const first = mkComplete([answerJson, verdictJson('yes', true)]);
    const r1 = await runGrounded(index, goldens, null, { yes: true }, { complete: first.fn, log: () => {} });
    expect(r1.judged).toBe(1);
    expect(r1.passed).toBe(1);
    expect(r1.accuracy).toBe(100);
    expect(first.tracker.calls).toBe(2); // answerer + judge

    const second = mkComplete([answerJson]);
    const r2 = await runGrounded(index, goldens, null, { yes: true }, { complete: second.fn, log: () => {} });
    expect(second.tracker.calls).toBe(0); // cache is the source of truth
    expect(r2.cachedServed).toBe(1);
    expect(r2.accuracy).toBe(100);
  });

  it('partial counts as fail; gate drives gateFailed', async () => {
    const index = await build();
    const goldens = [{ q: 'what color are the apples?', cites: ['fruit.md'], answer: 'Apples are red.' }];
    const { fn } = mkComplete([answerJson, verdictJson('partial', true)]);
    const r = await runGrounded(index, goldens, null, { yes: true, gate: 90 }, { complete: fn, log: () => {} });
    expect(r.passed).toBe(0);
    expect(r.partial).toBe(1);
    expect(r.gateFailed).toBe(true);
  });

  it('cached-only mode: no key → uncached results, never a crash', async () => {
    const index = await build();
    const goldens = [{ q: 'what color are the apples?', cites: ['fruit.md'], answer: 'Apples are red.' }];
    delete process.env['NVIDIA_API_KEY'];
    const r = await runGrounded(index, goldens, null, { yes: true }, { log: () => {} });
    expect(r.uncached).toBe(1);
    expect(r.judged).toBe(0);
    expect(r.gateFailed).toBe(false); // no judged questions → gate can't fail
  });

  it('questions without answer fields are excluded, not failed', async () => {
    const index = await build();
    const goldens = [
      { q: 'what color are the apples?', cites: ['fruit.md'], answer: 'Apples are red.' },
      { q: 'no expected answer here', cites: ['fruit.md'] },
    ];
    const { fn } = mkComplete([answerJson, verdictJson('yes', true)]);
    const r = await runGrounded(index, goldens, null, { yes: true }, { complete: fn, log: () => {} });
    expect(r.judged).toBe(1);
    expect(r.noAnswerField).toBe(1);
  });
});

describe('runEval --grounded integration', () => {
  it('grounded failure NEVER flips a deterministic pass; gate does (consciously)', async () => {
    const deps = (verdict: string) => ({
      embedder: new HashEmbedder(),
      reranker: null,
      complete: mkComplete([answerJson, verdictJson(verdict, false)]).fn,
      log: () => {},
    });
    // report-only default: deterministic passes → exit 0 even though grounded failed
    const code1 = await runEval(dir, { grounded: true, yes: true }, deps('no'));
    expect(code1).toBe(0);
    // conscious gate: same failure now gates
    rmSync(cache, { recursive: true, force: true }); // clear llm cache to re-judge
    const code2 = await runEval(dir, { grounded: true, yes: true, groundedGate: 90 }, deps('no'));
    expect(code2).toBe(1);
  });

  it('baseline v2 records grounded verdicts and diffs newly-failing', async () => {
    const passDeps = {
      embedder: new HashEmbedder(),
      reranker: null,
      complete: mkComplete([answerJson, verdictJson('yes', true)]).fn,
      log: () => {},
    };
    await runEval(dir, { grounded: true, yes: true, updateBaseline: true }, passDeps);
    const baseline = JSON.parse(
      (await import('node:fs')).readFileSync(path.join(dir, 'evals', 'baseline.json'), 'utf8'),
    ) as { version: number; grounded: { q: string; correct: string }[] };
    expect(baseline.version).toBe(2);
    expect(baseline.grounded[0]?.correct).toBe('yes');

    // Corpus change → chunkSetHash changes → re-judge with a failing verdict → newly-failing diff
    writeFileSync(path.join(dir, 'fruit.md'), '---\ntitle: Fruit\n---\n# Apples\napples are now GREEN sour fruit');
    const logs: string[] = [];
    const failDeps = {
      embedder: new HashEmbedder(),
      reranker: null,
      complete: mkComplete([answerJson, verdictJson('no', false)]).fn,
      log: (m: string) => logs.push(m),
    };
    await runEval(dir, { grounded: true, yes: true }, failDeps);
    expect(logs.join('\n')).toContain('grounded: 1 newly failing since baseline');
  });
});
