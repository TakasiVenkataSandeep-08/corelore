import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { BM25, tokenize, topN } from './bm25.js';
import { chunkDocs } from './chunk.js';
import { dot } from './dense.js';
import { hasUnclosedFrontmatter, parseMarkdown } from './parse.js';
import { cacheRoot } from './paths.js';
import { rrf, rrfScored } from './fuse.js';
import { EmbStore, embKey } from './embcache.js';
import type { Chunk, Doc, Embedder, Frontmatter } from './types.js';

const CACHE_FORMAT_VERSION = 1;

export { cacheRoot } from './paths.js';

/** Recursively load all .md files under dir, sorted for determinism (codepoint
 * order — locale-independent, so corpus hashes and rank tie-breaks are stable
 * across machines). Malformed frontmatter and unreadable files degrade
 * gracefully: served/skipped with a loud warning, never a crash. */
export function loadDocs(dir: string, warn: BuildLog = console.error): Doc[] {
  const root = path.resolve(dir);
  const docs: Doc[] = [];
  const walk = (d: string): void => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      throw new Error(`corelore: cannot read ${d} — not a directory, or it does not exist`);
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const fp = path.join(d, entry.name);
      if (entry.isSymbolicLink()) {
        warn(`corelore: skipping symlink ${fp} (symlinks are not followed)`);
      } else if (entry.isDirectory()) {
        walk(fp);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        let raw: string;
        try {
          raw = readFileSync(fp, 'utf8');
        } catch (err) {
          warn(
            `corelore: skipping unreadable file ${fp}: ${err instanceof Error ? err.message : String(err)}`,
          );
          continue;
        }
        if (hasUnclosedFrontmatter(raw)) {
          warn(
            `corelore: could not parse frontmatter in ${fp}: no closing "---" line — serving doc without metadata`,
          );
        }
        const { fm, body } = parseMarkdown(raw);
        docs.push({ rel: path.relative(root, fp).split(path.sep).join('/'), fm, body });
      }
    }
  };
  walk(root);
  return docs;
}

/** Content hash over relpaths + file contents + model id + cache format. */
export function corpusHash(docs: Doc[], embedderId: string): string {
  const h = createHash('sha256');
  h.update(`corelore-cache-v${CACHE_FORMAT_VERSION}\n${embedderId}\n`);
  for (const d of docs) {
    h.update(d.rel);
    h.update('\0');
    h.update(createHash('sha256').update(JSON.stringify(d.fm)).update(d.body).digest());
  }
  return h.digest('hex');
}

interface CacheMeta {
  version: number;
  model: string;
  dim: number;
  docs: { rel: string; fm: Frontmatter }[];
  chunks: Chunk[];
}

export interface BuildLog {
  (message: string): void;
}

export interface BuildStats {
  docs: number;
  tokensEst: number;
  ms: number;
  cacheHit: boolean;
}

export class Index {
  readonly byRel: Map<string, Doc>;
  private readonly bm25: BM25;
  /** Populated by build(); consumed by content-free instrumentation (M5). */
  stats: BuildStats = { docs: 0, tokensEst: 0, ms: 0, cacheHit: false };

  private constructor(
    readonly docs: Doc[],
    readonly chunks: Chunk[],
    readonly vecs: Float32Array[],
    private readonly embedder: Embedder,
  ) {
    this.byRel = new Map(docs.map((d) => [d.rel, d]));
    this.bm25 = new BM25(chunks.map((c) => tokenize(c.indexText)));
  }

  /**
   * Build (or load from ~/.cache/corelore/<corpus-hash>/) the index for a folder.
   * A cache hit skips embedding entirely and logs proof of that.
   */
  static async build(dir: string, embedder: Embedder, log: BuildLog = console.error): Promise<Index> {
    const t0 = Date.now();
    const docs = loadDocs(dir, log);
    if (docs.length === 0) {
      throw new Error(`corelore: no markdown files found under ${path.resolve(dir)}`);
    }
    const tokensEst = Math.floor(docs.reduce((s, d) => s + d.body.length, 0) / 4);
    const chunks = chunkDocs(docs);
    if (chunks.length === 0) {
      throw new Error(
        `corelore: ${docs.length} markdown file(s) under ${path.resolve(dir)} contain no indexable text (empty bodies?)`,
      );
    }
    const hash = corpusHash(docs, embedder.id);
    const cacheDir = path.join(cacheRoot(), hash);
    const metaPath = path.join(cacheDir, 'meta.json');
    const vecsPath = path.join(cacheDir, 'vectors.bin');

    if (existsSync(metaPath) && existsSync(vecsPath)) {
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as CacheMeta;
        const raw = readFileSync(vecsPath);
        if (
          meta.version === CACHE_FORMAT_VERSION &&
          meta.chunks.length === chunks.length &&
          meta.dim > 0 &&
          raw.byteLength === chunks.length * meta.dim * 4 // reject truncated/partial writes
        ) {
          const flat = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
          const vecs: Float32Array[] = [];
          for (let i = 0; i < meta.chunks.length; i++) {
            vecs.push(flat.slice(i * meta.dim, (i + 1) * meta.dim));
          }
          log(`corelore: index cache hit ${hash.slice(0, 12)} — skipping embedding (${chunks.length} chunks)`);
          const index = new Index(docs, chunks, vecs, embedder);
          index.stats = { docs: docs.length, tokensEst, ms: Date.now() - t0, cacheHit: true };
          return index;
        }
      } catch {
        // fall through to rebuild; cache is disposable by design
      }
    }

    // Content-addressed reuse (M11): identical indexText under the same model
    // always embeds to the same vector, so anything already in the
    // cross-corpus embedding cache can be reused verbatim — only genuinely
    // new/changed chunks need a model call. See ADR-018.
    const keys = chunks.map((c) => embKey(embedder.id, c.indexText));
    const store = EmbStore.load(embedder.id);
    const vecs: (Float32Array | undefined)[] = keys.map((k) => store.get(k));
    let toEmbedIdx = vecs.flatMap((v, i) => (v ? [] : [i]));

    log(
      `corelore: indexing ${docs.length} docs / ${chunks.length} chunks (${toEmbedIdx.length} embedded, ${chunks.length - toEmbedIdx.length} reused)`,
    );

    if (toEmbedIdx.length > 0) {
      const embedded = await embedder.embed(toEmbedIdx.map((i) => chunks[i]!.indexText));
      toEmbedIdx.forEach((i, j) => {
        vecs[i] = embedded[j];
      });
    }

    // Defensive guard: a reused vector should always match the freshly
    // embedded dimensionality (same model → same shape), but if the
    // cross-corpus pack were ever stale/inconsistent, re-embed rather than
    // assemble a ragged cache.
    const dim = vecs.find((v) => v)?.length ?? 0;
    const mismatched = vecs.flatMap((v, i) => (v && v.length !== dim ? [i] : []));
    if (mismatched.length > 0) {
      const reEmbedded = await embedder.embed(mismatched.map((i) => chunks[i]!.indexText));
      mismatched.forEach((i, j) => {
        vecs[i] = reEmbedded[j];
      });
      toEmbedIdx = toEmbedIdx.concat(mismatched);
    }

    const finalVecs = vecs as Float32Array[];
    store.putMany(toEmbedIdx.map((i) => ({ key: keys[i]!, vec: finalVecs[i]! })));

    const flat = new Float32Array(chunks.length * dim);
    finalVecs.forEach((v, i) => flat.set(v, i * dim));
    mkdirSync(cacheDir, { recursive: true });
    const meta: CacheMeta = {
      version: CACHE_FORMAT_VERSION,
      model: embedder.id,
      dim,
      docs: docs.map((d) => ({ rel: d.rel, fm: d.fm })),
      chunks,
    };
    // Atomic-ish: temp + rename, vectors before meta, so a crash/race between
    // concurrent `corelore serve` processes can't leave a loadable half-cache.
    writeFileSync(`${vecsPath}.tmp`, Buffer.from(flat.buffer, 0, flat.byteLength));
    renameSync(`${vecsPath}.tmp`, vecsPath);
    writeFileSync(`${metaPath}.tmp`, JSON.stringify(meta));
    renameSync(`${metaPath}.tmp`, metaPath);
    log(`corelore: index cached at ${cacheDir}`);
    const index = new Index(docs, chunks, finalVecs, embedder);
    index.stats = { docs: docs.length, tokensEst, ms: Date.now() - t0, cacheHit: false };
    return index;
  }

  private async denseRank(query: string, k: number): Promise<number[]> {
    const qv = this.embedder.embedQuery
      ? await this.embedder.embedQuery(query)
      : (await this.embedder.embed([query]))[0];
    if (!qv) return [];
    return topN(this.vecs.map((v) => dot(v, qv)), k);
  }

  private lexRank(query: string, k: number): number[] {
    return topN(this.bm25.scores(tokenize(query)), k);
  }

  /** Production pipeline: RRF(k=60) over top-`pool` dense + top-`pool` BM25 → top-k chunk indices. */
  async hybrid(query: string, k = 5, pool = 20): Promise<number[]> {
    const dense = await this.denseRank(query, pool);
    const lex = this.lexRank(query, pool);
    return rrf([dense, lex], k);
  }

  /** All fused candidates with RRF scores (up to 2×pool), for rank-adjusting layers (serve, M4 rerank). */
  async hybridScored(query: string, pool = 20): Promise<{ chunk: Chunk; doc: Doc; score: number }[]> {
    const dense = await this.denseRank(query, pool);
    const lex = this.lexRank(query, pool);
    return rrfScored([dense, lex]).flatMap(({ id, score }) => {
      const chunk = this.chunks[id];
      const doc = chunk && this.byRel.get(chunk.doc);
      return chunk && doc ? [{ chunk, doc, score }] : [];
    });
  }

  /** Top-k chunks with their parent doc, ready for citation formatting. */
  async search(query: string, k = 5): Promise<{ chunk: Chunk; doc: Doc }[]> {
    const ids = await this.hybrid(query, k);
    return ids.flatMap((i) => {
      const chunk = this.chunks[i];
      const doc = chunk && this.byRel.get(chunk.doc);
      return chunk && doc ? [{ chunk, doc }] : [];
    });
  }

  /**
   * Production retrieval (M4): fused top-20 candidates, optionally re-scored by
   * the cross-encoder over their indexed (breadcrumbed) text, descending.
   * Returns MORE than k so downstream layers (deprecation penalty) can re-rank
   * before truncating; callers slice to k.
   */
  async retrieve(
    query: string,
    reranker?: { score(query: string, texts: string[]): Promise<number[]> } | null,
    pool = 20,
  ): Promise<{ chunk: Chunk; doc: Doc; score: number }[]> {
    const fused = await this.hybridScored(query, pool);
    if (!reranker) return fused;
    const top = fused.slice(0, pool);
    const scores = await reranker.score(query, top.map((c) => c.chunk.indexText));
    return top
      .map((c, i) => ({ ...c, score: scores[i] ?? 0 }))
      .sort((a, b) => b.score - a.score);
  }
}
