import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cacheGet, cacheKey, cachePut } from './cache.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-llmcache-'));
  process.env['CORELORE_CACHE_DIR'] = dir;
});

afterEach(() => {
  delete process.env['CORELORE_CACHE_DIR'];
  rmSync(dir, { recursive: true, force: true });
});

describe('llm response cache', () => {
  it('round-trips and is keyed by content', () => {
    const key = cacheKey({ kind: 'gen', model: 'm', prompt_version: 'gen-1', content: 'abc' });
    expect(cacheGet(key)).toBeUndefined();
    cachePut(key, { kind: 'gen', model: 'm', promptVersion: 'gen-1' }, { hello: 1 });
    expect(cacheGet<{ hello: number }>(key)?.response).toEqual({ hello: 1 });
  });

  it('prompt-version changes produce different keys (prompt edits invalidate deliberately)', () => {
    const k1 = cacheKey({ kind: 'gen', model: 'm', prompt_version: 'gen-1', content: 'abc' });
    const k2 = cacheKey({ kind: 'gen', model: 'm', prompt_version: 'gen-2', content: 'abc' });
    expect(k1).not.toBe(k2);
  });

  it('key is order-independent over parts', () => {
    expect(cacheKey({ a: '1', b: '2' })).toBe(cacheKey({ b: '2', a: '1' }));
  });

  it('corrupt cache files are treated as misses', () => {
    const key = cacheKey({ content: 'x' });
    cachePut(key, { kind: 'gen', model: 'm', promptVersion: 'v' }, 1);
    writeFileSync(path.join(dir, 'llm', `${key}.json`), '{not json');
    expect(cacheGet(key)).toBeUndefined();
  });
});
