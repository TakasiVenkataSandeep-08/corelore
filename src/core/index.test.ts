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

/** Deterministic embedder (M11) whose vectors depend only on the input text,
 * so identical indexText → identical vector, matching real embedding
 * determinism — the property content-addressed reuse relies on. Tracks how
 * many texts were actually passed to embed(), to prove incremental reuse. */
class CountingEmbedder implements Embedder {
  readonly id = 'fake-embedder-v1';
  embeddedCount = 0;
  embed(texts: string[]): Promise<Float32Array[]> {
    this.embeddedCount += texts.length;
    return Promise.resolve(
      texts.map((t) => {
        const h = createHash('sha256').update(t).digest();
        const v = new Float32Array(8);
        for (let i = 0; i < 8; i++) v[i] = (h[i] ?? 0) / 255;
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
    // Cache root now also holds the cross-corpus `embeddings/` store (M11) as
    // a sibling of the per-corpus hash dir — still entirely under
    // CORELORE_CACHE_DIR, so the zero-files-in-user-folder invariant holds.
    const cacheEntries = readdirSync(cache).filter((e) => e !== 'embeddings');
    expect(cacheEntries).toHaveLength(1);
    expect(readdirSync(path.join(cache, cacheEntries[0] ?? '')).sort()).toEqual([
      'meta.json',
      'vectors.bin',
    ]);
    expect(readdirSync(path.join(cache, 'embeddings'))).toHaveLength(1); // one model's pack dir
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
    const entry = readdirSync(cache).find((e) => e !== 'embeddings') ?? '';
    const vecsPath = path.join(cache, entry, 'vectors.bin');
    const full = readFileSync(vecsPath);
    writeFileSync(vecsPath, full.subarray(0, 8)); // simulate disk-full/SIGKILL partial write
    const logs: string[] = [];
    const index = await Index.build(corpus, embedder, (m) => logs.push(m));
    // Not a *cache* hit (the per-corpus meta/vectors path is correctly
    // rejected) — but every chunk's vector is still content-addressable in
    // the cross-corpus embedding store from the first build (M11), so the
    // rebuild needs ZERO new calls to the embedder either way.
    expect(embedder.calls).toBe(1);
    expect(logs.some((l) => l.includes('cache hit'))).toBe(false);
    expect(logs.some((l) => l.includes('0 embedded'))).toBe(true);
    expect(index.vecs.every((v) => v.length > 0)).toBe(true);
  });

  it('content change invalidates the hash and re-embeds', async () => {
    const embedder = new HashEmbedder();
    await Index.build(corpus, embedder, () => {});
    writeFileSync(path.join(corpus, 'alpha.md'), '# Fruit\npears now');
    await Index.build(corpus, embedder, () => {});
    expect(embedder.calls).toBe(2);
    // distinct corpus hashes, plus the one shared `embeddings/` store (M11)
    expect(readdirSync(cache).filter((e) => e !== 'embeddings')).toHaveLength(2);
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

describe('Index build: incremental embedding reuse (M11)', () => {
  let corpus: string;
  let cache: string;

  const doc1 = () =>
    '---\ntitle: One\n---\n# H1a\nfirst doc, first section\n# H1b\nfirst doc, second section\n';
  const doc2 = () =>
    '---\ntitle: Two\n---\n# H2a\nsecond doc, first section\n# H2b\nsecond doc, second section\n';
  const doc3 = () =>
    '---\ntitle: Three\n---\n# H3a\nthird doc, first section\n# H3b\nthird doc, second section\n';

  beforeEach(() => {
    corpus = mkdtempSync(path.join(os.tmpdir(), 'corelore-incr-corpus-'));
    cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-incr-cache-'));
    process.env['CORELORE_CACHE_DIR'] = cache;
    writeFileSync(path.join(corpus, 'one.md'), doc1());
    writeFileSync(path.join(corpus, 'two.md'), doc2());
    writeFileSync(path.join(corpus, 'three.md'), doc3());
  });

  afterEach(() => {
    delete process.env['CORELORE_CACHE_DIR'];
    rmSync(corpus, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  });

  it('first build embeds every chunk (no prior cache to reuse)', async () => {
    const embedder = new CountingEmbedder();
    const index = await Index.build(corpus, embedder, () => {});
    expect(index.chunks).toHaveLength(6); // 3 docs x 2 headings each
    expect(embedder.embeddedCount).toBe(6);
  });

  it('editing one doc re-embeds only that doc\'s chunks; the rest are reused', async () => {
    await Index.build(corpus, new CountingEmbedder(), () => {});

    writeFileSync(
      path.join(corpus, 'two.md'),
      doc2().replaceAll('second doc,', 'EDITED second doc,'),
    );

    const logs: string[] = [];
    const embedder2 = new CountingEmbedder();
    const index2 = await Index.build(corpus, embedder2, (m) => logs.push(m));

    expect(embedder2.embeddedCount).toBe(2); // only two.md's 2 chunks changed
    expect(logs.some((l) => l.includes('2 embedded') && l.includes('4 reused'))).toBe(true);
    expect(index2.chunks).toHaveLength(6);
  });

  it('adding a new doc embeds only the new chunks', async () => {
    await Index.build(corpus, new CountingEmbedder(), () => {});

    writeFileSync(
      path.join(corpus, 'four.md'),
      '---\ntitle: Four\n---\n# H4a\nfourth doc, only section\n',
    );

    const embedder2 = new CountingEmbedder();
    const index2 = await Index.build(corpus, embedder2, () => {});
    expect(embedder2.embeddedCount).toBe(1); // four.md's single chunk
    expect(index2.chunks).toHaveLength(7);
  });

  it('deleting a doc embeds nothing new (pure subset of a previously seen corpus)', async () => {
    await Index.build(corpus, new CountingEmbedder(), () => {});

    rmSync(path.join(corpus, 'three.md'));

    const embedder2 = new CountingEmbedder();
    const index2 = await Index.build(corpus, embedder2, () => {});
    expect(embedder2.embeddedCount).toBe(0);
    expect(index2.chunks).toHaveLength(4);
  });

  it('reused vectors are correct: retrieval still finds the right doc after an unrelated edit', async () => {
    await Index.build(corpus, new CountingEmbedder(), () => {});

    // Edit an unrelated doc so we get a fresh corpus hash (cache MISS), while
    // one.md's chunks must come back out of the cross-corpus reuse cache.
    writeFileSync(path.join(corpus, 'three.md'), doc3().replace('third doc,', 'EDITED third doc,'));

    const index2 = await Index.build(corpus, new CountingEmbedder(), () => {});
    const results = await index2.search('first doc, first section', 5);
    expect(results[0]?.chunk.doc).toBe('one.md');
  });
});
