import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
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
    const out: Float32Array[] = [];
    const BATCH = 64; // bound peak memory on large corpora
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = texts.slice(i, i + BATCH);
      const tensor = await extract(batch, { pooling: 'cls', normalize: true });
      const dim = tensor.dims[1] ?? 0;
      for (let row = 0; row < batch.length; row++) {
        // copy: the tensor buffer is reused across calls
        out.push(normalizeVec(new Float32Array(tensor.data.subarray(row * dim, (row + 1) * dim))));
      }
    }
    return out;
  }

  async embedQuery(text: string): Promise<Float32Array | undefined> {
    return (await this.embed([text]))[0];
  }
}
