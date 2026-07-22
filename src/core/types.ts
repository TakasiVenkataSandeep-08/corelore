export type Frontmatter = Record<string, string>;

export interface Doc {
  /** Path relative to the served root, e.g. "tables/orders.md". */
  rel: string;
  fm: Frontmatter;
  body: string;
}

export interface Chunk {
  doc: string;
  /** Raw display text. */
  text: string;
  /** Breadcrumbed text that gets indexed: "[{title} | {type}] {description} > {heading}: {text}". */
  indexText: string;
  /** Heading the chunk lives under ("Overview" for pre-first-heading text). */
  loc: string;
}

export interface Embedder {
  /** Identifies the model; part of the index cache key. */
  readonly id: string;
  /**
   * Returns vectors in INPUT ORDER: result[i] is the embedding of texts[i].
   * Implementations may reorder internally for efficiency (e.g. batching by
   * length to reduce padding, ADR-021) but MUST restore input order before
   * returning — callers index results positionally and never rely on batch
   * boundaries.
   */
  embed(texts: string[]): Promise<Float32Array[]>;
  /** Optional fast path for single short queries (same vectors, lower latency). */
  embedQuery?(text: string): Promise<Float32Array | undefined>;
}
