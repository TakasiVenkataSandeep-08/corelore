import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EmbStore, embKey } from './embcache.js';

describe('EmbStore', () => {
  let cache: string;

  beforeEach(() => {
    cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-embcache-'));
    process.env['CORELORE_CACHE_DIR'] = cache;
  });

  afterEach(() => {
    delete process.env['CORELORE_CACHE_DIR'];
    rmSync(cache, { recursive: true, force: true });
  });

  it('embKey is a deterministic function of (modelId, indexText)', () => {
    expect(embKey('m1', 'hello')).toBe(embKey('m1', 'hello'));
    expect(embKey('m1', 'hello')).not.toBe(embKey('m2', 'hello'));
    expect(embKey('m1', 'hello')).not.toBe(embKey('m1', 'world'));
  });

  it('put then get roundtrips identical floats', () => {
    const store = EmbStore.load('model-a');
    const vec = new Float32Array([0.1, -0.2, 0.3, 1e-7]);
    const key = embKey('model-a', 'some chunk text');
    store.putMany([{ key, vec }]);

    const reloaded = EmbStore.load('model-a');
    const got = reloaded.get(key);
    expect(got).toBeDefined();
    expect(Array.from(got ?? [])).toEqual(Array.from(vec));
  });

  it('unknown key returns undefined', () => {
    const store = EmbStore.load('model-b');
    store.putMany([{ key: embKey('model-b', 'x'), vec: new Float32Array([1, 2]) }]);
    expect(store.get(embKey('model-b', 'does-not-exist'))).toBeUndefined();
  });

  it('a fresh store for a model with no pack on disk is empty (no throw)', () => {
    const store = EmbStore.load('never-used-model');
    expect(store.get(embKey('never-used-model', 'anything'))).toBeUndefined();
  });

  it('corrupt pack.bin (truncated to a non-multiple of dim*4) yields an empty store, no throw', () => {
    const store = EmbStore.load('model-c');
    store.putMany([{ key: embKey('model-c', 'a'), vec: new Float32Array([1, 2, 3, 4]) }]);

    const storeDir = path.join(cache, 'embeddings', 'model-c');
    const binPath = path.join(storeDir, 'pack.bin');
    // dim=4 floats=16 bytes; truncate to 5 bytes so byteLength % (dim*4) !== 0
    writeFileSync(binPath, Buffer.alloc(5));

    expect(() => EmbStore.load('model-c')).not.toThrow();
    const reloaded = EmbStore.load('model-c');
    expect(reloaded.get(embKey('model-c', 'a'))).toBeUndefined();
  });

  it('pack.json with version !== 1 yields an empty store', () => {
    const store = EmbStore.load('model-d');
    store.putMany([{ key: embKey('model-d', 'a'), vec: new Float32Array([1, 2]) }]);

    const storeDir = path.join(cache, 'embeddings', 'model-d');
    const metaPath = path.join(storeDir, 'pack.json');
    writeFileSync(metaPath, JSON.stringify({ version: 99, dim: 2, entries: {} }));

    const reloaded = EmbStore.load('model-d');
    expect(reloaded.get(embKey('model-d', 'a'))).toBeUndefined();
  });

  it('malformed pack.json (unparseable) yields an empty store, no throw', () => {
    const storeDir = path.join(cache, 'embeddings', 'model-e');
    mkdirSync(storeDir, { recursive: true });
    writeFileSync(path.join(storeDir, 'pack.json'), '{ not json');
    writeFileSync(path.join(storeDir, 'pack.bin'), Buffer.alloc(8));

    expect(() => EmbStore.load('model-e')).not.toThrow();
    expect(EmbStore.load('model-e').get('anything')).toBeUndefined();
  });

  it('putMany with a held lock skips persistence without throwing', () => {
    const store = EmbStore.load('model-f');
    const storeDir = path.join(cache, 'embeddings', 'model-f');
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(path.join(storeDir, 'pack.lock')); // simulate a concurrent writer

    expect(() =>
      store.putMany([{ key: embKey('model-f', 'a'), vec: new Float32Array([1, 2]) }]),
    ).not.toThrow();
    // Nothing was persisted — no pack.json/pack.bin written under the held lock.
    expect(readdirSync(storeDir).sort()).toEqual(['pack.lock']);
  });

  it('putMany skips items whose vector length differs from the store dim', () => {
    const store = EmbStore.load('model-g');
    store.putMany([{ key: embKey('model-g', 'a'), vec: new Float32Array([1, 2, 3]) }]);
    // wrong dim — should be silently skipped, not corrupt the pack
    store.putMany([{ key: embKey('model-g', 'b'), vec: new Float32Array([1, 2]) }]);

    const reloaded = EmbStore.load('model-g');
    expect(reloaded.get(embKey('model-g', 'a'))).toBeDefined();
    expect(reloaded.get(embKey('model-g', 'b'))).toBeUndefined();
  });
});
