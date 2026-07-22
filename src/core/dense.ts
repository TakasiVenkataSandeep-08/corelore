import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { planLengthAwareBatches } from './batch.js';
import { MAX_SECTION_CHARS } from './chunk.js';
import { defaultModelDir } from './paths.js';
import type { Embedder } from './types.js';

export const DEFAULT_MODEL_ID = 'Xenova/bge-small-en-v1.5';

export function normalizeVec(v: Float32Array): Float32Array {
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  if (norm === 0) return v;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = (v[i] ?? 0) / norm;
  return out;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
  return s;
}

interface Extractor {
  (texts: string[], opts: { pooling: 'cls'; normalize: boolean }): Promise<{
    dims: number[];
    data: Float32Array;
  }>;
}

/**
 * On-device embeddings (BGE-small-en-v1.5, 384-d) via transformers.js — the
 * same runtime as the reranker (ADR-013): raw text, no query:/passage:
 * prefixes, CLS pooling, L2-normalized. Dynamic padding makes short queries
 * fast without a separate session. Module imported lazily so unit tests never
 * touch ONNX.
 */
export class LocalEmbedder implements Embedder {
  readonly id = DEFAULT_MODEL_ID;
  private extractor: Extractor | null = null;

  constructor(private readonly modelDir: string = defaultModelDir()) {}

  private async init(): Promise<Extractor> {
    if (this.extractor) return this.extractor;
    const { env, pipeline } = await import('@huggingface/transformers');
    mkdirSync(this.modelDir, { recursive: true });
    env.cacheDir = this.modelDir;
    if (process.env['CORELORE_OFFLINE']) env.allowRemoteModels = false;
    if (!existsSync(path.join(this.modelDir, DEFAULT_MODEL_ID))) {
      console.error(
        `corelore: downloading the embedding model (~130MB, one time) to ${this.modelDir} …`,
      );
    }
    try {
      this.extractor = (await pipeline('feature-extraction', DEFAULT_MODEL_ID, {
        dtype: 'fp32',
      })) as unknown as Extractor;
    } catch (err) {
      throw new Error(
        `corelore: could not load the embedding model (offline, or a proxy blocking huggingface.co?). ` +
          `Connect once so the one-time download can complete, or pre-seed --model-dir from a machine that has it. ` +
          `(${err instanceof Error ? err.message : String(err)})`,
      );
    }
    return this.extractor;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    const extract = await this.init();
    // Length-aware batching (ADR-021): transformers.js pads every item in a
    // batch up to the longest item in that batch, so sorting short-to-long
    // before batching bounds wasted padding instead of only bounding batch
    // count. Padding is attention-masked, so each vector is bit-identical
    // regardless of batching — we scatter results back to the ORIGINAL
    // input order below so every caller sees embed(texts)[i] === embed of
    // texts[i], unchanged.
    const order = planLengthAwareBatches(
      texts.map((t) => t.length),
      { maxPaddedChars: 64 * MAX_SECTION_CHARS, maxCount: 256 },
    );
    const out = new Array<Float32Array>(texts.length);
    for (const batch of order) {
      const tensor = await extract(
        batch.map((i) => texts[i]!),
        { pooling: 'cls', normalize: true },
      );
      const dim = tensor.dims[1] ?? 0;
      batch.forEach((origIdx, row) => {
        // copy: the tensor buffer is reused across calls
        out[origIdx] = normalizeVec(
          new Float32Array(tensor.data.subarray(row * dim, (row + 1) * dim)),
        );
      });
    }
    return out;
  }

  async embedQuery(text: string): Promise<Float32Array | undefined> {
    return (await this.embed([text]))[0];
  }
}
