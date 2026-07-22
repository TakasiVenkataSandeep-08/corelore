import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cacheRoot } from './paths.js';

const PACK_FORMAT_VERSION = 1;

interface PackMeta {
  version: number;
  dim: number;
  /** key -> float offset into pack.bin (offset / dim = ordinal). */
  entries: Record<string, number>;
}

/** Content-addressed key for one (model, indexText) pair — identical text under
 * the same model always resolves to the same vector, so this key is the sole
 * basis for cross-corpus embedding reuse. */
export function embKey(modelId: string, indexText: string): string {
  return createHash('sha256').update(modelId).update('\0').update(indexText).digest('hex');
}

function storeDirFor(modelId: string): string {
  return path.join(cacheRoot(), 'embeddings', modelId.replace(/[^\w.-]/g, '_'));
}

/**
 * Cross-corpus, content-addressed embedding cache: one append-only vector
 * pack per embedder model, keyed by embKey(modelId, indexText). Disposable by
 * design — any read/parse/fs failure degrades to an empty store rather than
 * throwing, and a held lock just skips persistence for that run (the caller
 * still has its freshly computed vectors either way).
 */
export class EmbStore {
  private constructor(
    private readonly storeDir: string,
    private dim: number,
    private entries: Record<string, number>,
    private buffer: Float32Array,
  ) {}

  static load(modelId: string): EmbStore {
    return EmbStore.loadFrom(storeDirFor(modelId));
  }

  private static loadFrom(storeDir: string): EmbStore {
    const empty = (): EmbStore => new EmbStore(storeDir, 0, {}, new Float32Array(0));
    try {
      const metaPath = path.join(storeDir, 'pack.json');
      const binPath = path.join(storeDir, 'pack.bin');
      if (!existsSync(metaPath) || !existsSync(binPath)) return empty();
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<PackMeta>;
      const raw = readFileSync(binPath);
      const dim = meta.dim ?? 0;
      if (meta.version !== PACK_FORMAT_VERSION || !(dim > 0) || raw.byteLength % (dim * 4) !== 0) {
        return empty();
      }
      const floatLen = raw.byteLength / 4;
      const entries = meta.entries ?? {};
      for (const off of Object.values(entries)) {
        if (!Number.isInteger(off) || off < 0 || off % dim !== 0 || off + dim > floatLen) {
          return empty(); // inconsistent index — treat the whole pack as unusable
        }
      }
      const buffer = new Float32Array(raw.buffer, raw.byteOffset, floatLen);
      return new EmbStore(storeDir, dim, entries, buffer);
    } catch {
      return empty();
    }
  }

  /** Reused vector for a content-addressed key, or undefined on a miss. Always
   * a copy (never an alias into the shared backing buffer). */
  get(key: string): Float32Array | undefined {
    if (this.dim === 0) return undefined;
    const off = this.entries[key];
    if (off === undefined) return undefined;
    return this.buffer.slice(off, off + this.dim);
  }

  /** Append newly embedded vectors and persist. Best-effort: a held lock or
   * any fs error means this run's vectors simply aren't cached for next time —
   * never a thrown error, since the cache is disposable. */
  putMany(items: { key: string; vec: Float32Array }[]): void {
    if (items.length === 0) return;
    const lockDir = path.join(this.storeDir, 'pack.lock');
    try {
      mkdirSync(this.storeDir, { recursive: true });
      mkdirSync(lockDir); // exclusive: throws EEXIST if another writer holds it
    } catch {
      return; // lock held (or fs error) — skip persistence entirely this run
    }
    try {
      // Re-read the latest on-disk state under the lock so a concurrent
      // writer's appends since our initial load() aren't clobbered.
      const fresh = EmbStore.loadFrom(this.storeDir);
      let dim = fresh.dim;
      const entries: Record<string, number> = { ...fresh.entries };
      const parts: Buffer[] = [
        Buffer.from(fresh.buffer.buffer, fresh.buffer.byteOffset, fresh.buffer.byteLength),
      ];
      let nextOffset = fresh.buffer.length;

      for (const { key, vec } of items) {
        if (dim === 0) dim = vec.length;
        if (vec.length !== dim) continue; // defensive: never mix dims in one pack
        if (Object.prototype.hasOwnProperty.call(entries, key)) continue; // already cached
        parts.push(Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength));
        entries[key] = nextOffset;
        nextOffset += dim;
      }

      const newBuf = Buffer.concat(parts);
      const meta: PackMeta = { version: PACK_FORMAT_VERSION, dim, entries };
      const binPath = path.join(this.storeDir, 'pack.bin');
      const metaPath = path.join(this.storeDir, 'pack.json');
      // Data before pointer, same atomic idiom as the per-corpus cache.
      writeFileSync(`${binPath}.tmp`, newBuf);
      renameSync(`${binPath}.tmp`, binPath);
      writeFileSync(`${metaPath}.tmp`, JSON.stringify(meta));
      renameSync(`${metaPath}.tmp`, metaPath);

      this.dim = dim;
      this.entries = entries;
      this.buffer = new Float32Array(newBuf.buffer, newBuf.byteOffset, newBuf.byteLength / 4);
    } catch {
      // tolerate; the embedding cache is disposable by design
    } finally {
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup only
      }
    }
  }
}
