import path from 'node:path';
import { cacheRoot } from './paths.js';

export const RERANK_MODEL_ID = 'Xenova/ms-marco-MiniLM-L-6-v2';

export interface Reranker {
  readonly id: string;
  /** Relevance score in (0, 1) for each (query, text) pair — sigmoid of the cross-encoder logit,
   * so downstream multiplicative penalties (deprecation ×0.5) stay monotone. */
  score(query: string, texts: string[]): Promise<number[]>;
}

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

interface TransformersModules {
  tokenizer: (
    q: string[],
    opts: { text_pair: string[]; padding: boolean; truncation: boolean; max_length: number },
  ) => unknown;
  model: (inputs: unknown) => Promise<{ logits: { data: ArrayLike<number> } }>;
}

/** Pair-sequence cap. 256 keeps p50 inside the <800ms budget (ARCHITECTURE
 * §Performance) at no measured quality cost on the benchmark vs 512. */
const MAX_LENGTH = 256;

/**
 * Cross-encoder reranker (ADR-007). Model cached under ~/.cache/corelore/models
 * (or $CORELORE_CACHE_DIR/models); set CORELORE_OFFLINE=1 to forbid downloads and
 * prove the cached model works offline.
 */
export class CrossEncoderReranker implements Reranker {
  readonly id = RERANK_MODEL_ID;
  private modules: TransformersModules | null = null;

  constructor(private readonly modelDir: string = path.join(cacheRoot(), 'models')) {}

  private async init(): Promise<TransformersModules> {
    if (this.modules) return this.modules;
    const { env, AutoTokenizer, AutoModelForSequenceClassification } = await import(
      '@huggingface/transformers'
    );
    const { existsSync, mkdirSync } = await import('node:fs');
    mkdirSync(this.modelDir, { recursive: true });
    env.cacheDir = this.modelDir;
    if (process.env['CORELORE_OFFLINE']) env.allowRemoteModels = false;
    if (!existsSync(path.join(this.modelDir, RERANK_MODEL_ID))) {
      console.error(
        `corelore: downloading the reranker model (~23MB, one time) to ${this.modelDir} …`,
      );
    }
    let tokenizer, model;
    try {
      tokenizer = await AutoTokenizer.from_pretrained(RERANK_MODEL_ID);
      model = await AutoModelForSequenceClassification.from_pretrained(RERANK_MODEL_ID, {
        dtype: 'q8',
      });
    } catch (err) {
      throw new Error(
        `corelore: could not load the reranker model (offline, or a proxy blocking huggingface.co?). ` +
          `Connect once for the one-time download, pre-seed the cache, or run with --no-rerank. ` +
          `(${err instanceof Error ? err.message : String(err)})`,
      );
    }
    this.modules = {
      tokenizer: (q, opts) => tokenizer(q, opts),
      model: (inputs) => model(inputs) as Promise<{ logits: { data: ArrayLike<number> } }>,
    };
    return this.modules;
  }

  async score(query: string, texts: string[]): Promise<number[]> {
    if (texts.length === 0) return [];
    const { tokenizer, model } = await this.init();
    const inputs = tokenizer(new Array<string>(texts.length).fill(query), {
      text_pair: texts,
      padding: true,
      truncation: true,
      max_length: MAX_LENGTH,
    });
    const { logits } = await model(inputs);
    return Array.from(logits.data, sigmoid);
  }
}
