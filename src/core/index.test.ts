import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { normalizeVec } from './dense.js';
import { Index, corpusHash, loadDocs } from './index.js';
import { tokenize } from './bm25.js';
import type { Embedder } from './types.js';

/** Deterministic, model-free embedder for tests (ARCHITECTURE §Testing). */
class HashEmbedder implements Embedder {
  readonly id = 'hash-embedder-for-tests';
  calls = 0;
  embed(texts: string[]): Promise<Float32Array[]> {
    this.calls += 1;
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

const snapshot = (dir: string): string =>
  JSON.stringify(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .map((e) => {
        const fp = path.join(e.parentPath, e.name);
        const st = statSync(fp);
        return [fp, e.isFile() ? st.size : 0, st.mtimeMs];
      })
      .sort(),
  );

describe('Index build + cache', () => {
  let corpus: string;
  let cache: string;

  beforeEach(() => {
    corpus = mkdtempSync(path.join(os.tmpdir(), 'corelore-corpus-'));
    cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-cache-'));
    process.env['CORELORE_CACHE_DIR'] = cache;
    writeFileSync(
      path.join(corpus, 'alpha.md'),
      '---\ntitle: Alpha\ntype: Doc\ndescription: About apples.\n---\n# Fruit\napples are red and sweet',
    );
    writeFileSync(
      path.join(corpus, 'beta.md'),
      '---\ntitle: Beta\nstatus: deprecated\n---\n# Veg\ncarrots are orange crunchy roots',
    );
  });

  afterEach(() => {
    delete process.env['CORELORE_CACHE_DIR'];
    rmSync(corpus, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  });

  it('writes ZERO files into the user folder; cache lands in CORELORE_CACHE_DIR', async () => {
    const before = snapshot(corpus);
    await Index.build(corpus, new HashEmbedder(), () => {});
    expect(snapshot(corpus)).toBe(before);
    const cacheEntries = readdirSync(cache);
    expect(cacheEntries).toHaveLength(1);
    expect(readdirSync(path.join(cache, cacheEntries[0] ?? '')).sort()).toEqual([
      'meta.json',
      'vectors.bin',
    ]);
  });

  it('second build is a cache hit: no re-embedding, and it logs proof', async () => {
    const embedder = new HashEmbedder();
    await Index.build(corpus, embedder, () => {});
    expect(embedder.calls).toBe(1);

    const logs: string[] = [];
    const index = await Index.build(corpus, embedder, (m) => logs.push(m));
    expect(embedder.calls).toBe(1); // untouched — vectors came from cache
    expect(logs.some((l) => l.includes('cache hit') && l.includes('skipping embedding'))).toBe(true);
    expect(index.chunks.length).toBeGreaterThan(0);
    expect(index.vecs).toHaveLength(index.chunks.length);
  });

  it('REGRESSION: a truncated vectors.bin is rejected and triggers a clean rebuild', async () => {
    const embedder = new HashEmbedder();
    await Index.build(corpus, embedder, () => {});
    const entry = readdirSync(cache)[0] ?? '';
    const vecsPath = path.join(cache, entry, 'vectors.bin');
    const full = readFileSync(vecsPath);
    writeFileSync(vecsPath, full.subarray(0, 8)); // simulate disk-full/SIGKILL partial write
    const logs: string[] = [];
    const index = await Index.build(corpus, embedder, (m) => logs.push(m));
    expect(embedder.calls).toBe(2); // re-embedded, not a fake cache hit
    expect(logs.some((l) => l.includes('cache hit'))).toBe(false);
    expect(index.vecs.every((v) => v.length > 0)).toBe(true);
  });

  it('content change invalidates the hash and re-embeds', async () => {
    const embedder = new HashEmbedder();
    await Index.build(corpus, embedder, () => {});
    writeFileSync(path.join(corpus, 'alpha.md'), '# Fruit\npears now');
    await Index.build(corpus, embedder, () => {});
    expect(embedder.calls).toBe(2);
    expect(readdirSync(cache)).toHaveLength(2); // distinct corpus hashes
  });

  it('hybrid search retrieves the right doc and search() carries frontmatter', async () => {
    const index = await Index.build(corpus, new HashEmbedder(), () => {});
    const results = await index.search('crunchy orange carrots', 5);
    expect(results[0]?.chunk.doc).toBe('beta.md');
    expect(results[0]?.doc.fm['status']).toBe('deprecated');
    expect(results[0]?.chunk.loc).toBe('Veg');
  });

  it('errors loudly on an empty folder', async () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), 'corelore-empty-'));
    await expect(Index.build(empty, new HashEmbedder(), () => {})).rejects.toThrow(
      /no markdown files/,
    );
    rmSync(empty, { recursive: true });
  });

  it('corpusHash is stable across load order and sensitive to fm changes', () => {
    const docs = loadDocs(corpus);
    const h1 = corpusHash(docs, 'm');
    expect(corpusHash([...docs], 'm')).toBe(h1);
    expect(corpusHash(docs, 'other-model')).not.toBe(h1);
    const mutated = docs.map((d) =>
      d.rel === 'beta.md' ? { ...d, fm: { ...d.fm, status: 'active' } } : d,
    );
    expect(corpusHash(mutated, 'm')).not.toBe(h1);
  });
});
