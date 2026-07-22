import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tokenize } from './bm25.js';
import { normalizeVec } from './dense.js';
import { Index } from './index.js';
import { searchWithMetadata } from '../serve/format.js';
import type { Reranker } from './rerank.js';
import type { Embedder } from './types.js';

class HashEmbedder implements Embedder {
  readonly id = 'hash-embedder-for-tests';
  embed(texts: string[]): Promise<Float32Array[]> {
    return Promise.resolve(
      texts.map((t) => {
        const v = new Float32Array(32).fill(1e-6);
        for (const tok of tokenize(t)) {
          const h = createHash('sha256').update(tok).digest();
          const slot = (h[0] ?? 0) % 32;
          v[slot] = (v[slot] ?? 0) + 1;
        }
        return normalizeVec(v);
      }),
    );
  }
}

/** Deterministic fake: scores by keyword overlap, records calls. */
class KeywordReranker implements Reranker {
  readonly id = 'keyword-reranker-for-tests';
  calls: { query: string; texts: string[] }[] = [];
  score(query: string, texts: string[]): Promise<number[]> {
    this.calls.push({ query, texts });
    const qToks = new Set(tokenize(query));
    return Promise.resolve(
      texts.map((t) => {
        const toks = tokenize(t);
        const hit = toks.filter((x) => qToks.has(x)).length;
        return hit / Math.max(1, toks.length);
      }),
    );
  }
}

let dir: string;
let cache: string;
let index: Index;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-rerank-'));
  cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-rerank-cache-'));
  process.env['CORELORE_CACHE_DIR'] = cache;
  writeFileSync(
    path.join(dir, 'a.md'),
    '---\ntitle: A\n---\n# One\nzebra quilt matches nothing else here',
  );
  writeFileSync(
    path.join(dir, 'b.md'),
    '---\ntitle: B\n---\n# Two\nzebra zebra zebra quilt quilt exact phrase target',
  );
  index = await Index.build(dir, new HashEmbedder(), () => {});
});

afterAll(() => {
  delete process.env['CORELORE_CACHE_DIR'];
  rmSync(dir, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

describe('Index.retrieve with a reranker', () => {
  it('rescoring reorders candidates and scores are the reranker’s', async () => {
    const reranker = new KeywordReranker();
    const results = await index.retrieve('zebra quilt', reranker);
    expect(reranker.calls).toHaveLength(1);
    expect(reranker.calls[0]?.texts.length).toBeGreaterThan(0);
    // b.md's chunk is denser in query terms → must rank first with a positive score.
    expect(results[0]?.chunk.doc).toBe('b.md');
    const scores = results.map((r) => r.score);
    expect([...scores].sort((x, y) => y - x)).toEqual(scores);
  });

  it('without a reranker, retrieve returns the fused RRF ordering', async () => {
    const results = await index.retrieve('zebra quilt', null);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.score > 0)).toBe(true);
  });

  it('deprecation penalty composes with rerank scores in searchWithMetadata', async () => {
    const depDir = mkdtempSync(path.join(os.tmpdir(), 'corelore-dep-'));
    try {
      writeFileSync(
        path.join(depDir, 'live.md'),
        '---\ntitle: Live\n---\n# X\nzebra quilt zebra quilt guidance',
      );
      writeFileSync(
        path.join(depDir, 'dead.md'),
        '---\ntitle: Dead\nstatus: deprecated\n---\n# X\nzebra quilt zebra quilt zebra quilt',
      );
      const depIndex = await Index.build(depDir, new HashEmbedder(), () => {});
      const reranker = new KeywordReranker();
      const noPenalty = await depIndex.retrieve('zebra quilt', reranker);
      expect(noPenalty[0]?.chunk.doc).toBe('dead.md'); // wins on raw relevance
      const results = await searchWithMetadata(depIndex, 'zebra quilt', 5, new Date(), reranker);
      expect(results[0]?.doc).toBe('live.md'); // ×0.5 flips it
      expect(results.map((r) => r.doc)).toContain('dead.md'); // never dropped
      expect(results.find((r) => r.doc === 'dead.md')?.deprecated).toBe(true);
    } finally {
      rmSync(depDir, { recursive: true, force: true });
    }
  });
});
