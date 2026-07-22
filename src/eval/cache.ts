import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cacheRoot } from '../core/paths.js';

/**
 * Content-addressed LLM response cache (ADR-014/015). Determinism strategy:
 * temperature is not reliable across providers, so the cache IS the source of
 * truth — a re-run with unchanged inputs makes zero API calls and reproduces
 * byte-identical results. Keys embed a PROMPT_VERSION per call-site so prompt
 * edits deliberately invalidate.
 */

export interface CacheEntry<T> {
  v: 1;
  kind: string;
  model: string;
  prompt_version: string;
  created: string;
  response: T;
}

function llmCacheDir(): string {
  return path.join(cacheRoot(), 'llm');
}

export function cacheKey(parts: Record<string, string>): string {
  const stable = JSON.stringify(Object.fromEntries(Object.entries(parts).sort()));
  return createHash('sha256').update(stable).digest('hex');
}

export function cacheGet<T>(key: string): CacheEntry<T> | undefined {
  const fp = path.join(llmCacheDir(), `${key}.json`);
  if (!existsSync(fp)) return undefined;
  try {
    const entry = JSON.parse(readFileSync(fp, 'utf8')) as CacheEntry<T>;
    return entry.v === 1 ? entry : undefined;
  } catch {
    return undefined; // disposable, like the index cache
  }
}

export function cachePut<T>(
  key: string,
  meta: { kind: string; model: string; promptVersion: string },
  response: T,
): void {
  const dir = llmCacheDir();
  mkdirSync(dir, { recursive: true });
  const entry: CacheEntry<T> = {
    v: 1,
    kind: meta.kind,
    model: meta.model,
    prompt_version: meta.promptVersion,
    created: new Date().toISOString(),
    response,
  };
  const fp = path.join(dir, `${key}.json`);
  writeFileSync(`${fp}.tmp`, JSON.stringify(entry));
  renameSync(`${fp}.tmp`, fp);
}
