import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tokenize } from '../core/bm25.js';
import { normalizeVec } from '../core/dense.js';
import { loadGoldens, runEval } from './eval.js';
import type { Embedder } from '../core/types.js';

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
let logs: string[];
const deps = { embedder: new HashEmbedder(), reranker: null, log: (m: string) => logs.push(m) };

beforeEach(() => {
  logs = [];
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-eval-'));
  cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-eval-cache-'));
  process.env['CORELORE_CACHE_DIR'] = cache;
  writeFileSync(path.join(dir, 'fruit.md'), '---\ntitle: Fruit\n---\n# Apples\napples are red sweet orchard fruit');
  writeFileSync(path.join(dir, 'veg.md'), '---\ntitle: Veg\n---\n# Carrots\ncarrots are orange crunchy roots');
  mkdirSync(path.join(dir, 'evals'));
  // k: 1 so that the tiny two-doc corpus can actually produce failures.
  writeFileSync(
    path.join(dir, 'evals', 'core.yaml'),
    '- q: red sweet apples\n  cites: [fruit.md]\n  k: 1\n- q: orange crunchy carrots\n  cites: [veg.md]\n  k: 1\n',
  );
});

afterEach(() => {
  delete process.env['CORELORE_CACHE_DIR'];
  rmSync(dir, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

describe('loadGoldens', () => {
  it('reads evals/*.yaml and validates entries', () => {
    expect(loadGoldens(dir)).toHaveLength(2);
    writeFileSync(path.join(dir, 'evals', 'bad.yaml'), '- q: no cites here\n');
    expect(() => loadGoldens(dir)).toThrow(/entry 1 is invalid/);
  });

  it('fails loud with format help when no evals exist', () => {
    rmSync(path.join(dir, 'evals'), { recursive: true });
    expect(() => loadGoldens(dir)).toThrow(/no golden questions found/);
  });
});

describe('runEval', () => {
  it('passes when all cited docs are retrieved; exit 0', async () => {
    const code = await runEval(dir, {}, deps);
    expect(code).toBe(0);
    expect(logs.join('\n')).toContain('2/2 passing');
  });

  it('fails with exit 1 and got-vs-expected detail when a cite is missing', async () => {
    writeFileSync(
      path.join(dir, 'evals', 'core.yaml'),
      '- q: red sweet apples\n  cites: [veg.md]\n  k: 1\n', // wrong doc on purpose
    );
    const code = await runEval(dir, {}, deps);
    expect(code).toBe(1);
    const out = logs.join('\n');
    expect(out).toContain('✗ red sweet apples');
    expect(out).toContain('expected cites: veg.md');
    expect(out).toContain('0/1 passing');
  });

  it('writes baseline ONLY with --update-baseline, then diffs newly-failing runs against it', async () => {
    await runEval(dir, {}, deps);
    expect(existsSync(path.join(dir, 'evals', 'baseline.json'))).toBe(false); // no silent writes

    await runEval(dir, { updateBaseline: true }, deps);
    const baseline = JSON.parse(readFileSync(path.join(dir, 'evals', 'baseline.json'), 'utf8')) as {
      results: { q: string; pass: boolean }[];
    };
    expect(baseline.results).toHaveLength(2);

    // Break the corpus so a previously-passing question fails deterministically:
    // fruit.md loses the apple terms AND veg.md gains them → top-1 flips to veg.md.
    writeFileSync(path.join(dir, 'fruit.md'), '---\ntitle: Fruit\n---\n# Bananas\nbananas only now');
    writeFileSync(
      path.join(dir, 'veg.md'),
      '---\ntitle: Veg\n---\n# Carrots\ncarrots are orange crunchy roots. red sweet apples mentioned here too',
    );
    logs = [];
    const code = await runEval(dir, {}, deps);
    expect(code).toBe(1);
    const out = logs.join('\n');
    expect(out).toContain('newly failing since baseline');
    expect(out).toContain('✗ red sweet apples');
  });
});
