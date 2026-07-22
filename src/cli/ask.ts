import { LocalEmbedder } from '../core/dense.js';
import { Index } from '../core/index.js';
import { CrossEncoderReranker } from '../core/rerank.js';
import { formatCitation, searchWithMetadata } from '../serve/format.js';
import { classifyQuery } from '../telemetry/classify.js';
import { Telemetry } from '../telemetry/telemetry.js';

export interface AskOptions {
  modelDir?: string;
  k?: number;
  rerank?: boolean;
}

export async function runAsk(dir: string, question: string, opts: AskOptions = {}): Promise<void> {
  const embedder = new LocalEmbedder(opts.modelDir);
  const telemetry = new Telemetry();
  const index = await Index.build(dir, embedder);
  telemetry.emit(
    'index_built',
    {
      docs: index.stats.docs,
      tokens_est: index.stats.tokensEst,
      ms: index.stats.ms,
      cache_hit: index.stats.cacheHit,
    },
    dir,
  );
  const reranker = opts.rerank === false ? null : new CrossEncoderReranker();
  const k = opts.k ?? 5;
  const t0 = Date.now();
  const results = await searchWithMetadata(index, question, k, new Date(), reranker);
  telemetry.emit(
    'query',
    {
      type: classifyQuery(question),
      latency_ms: Date.now() - t0,
      k,
      deprecated_flag_shown: results.some((r) => r.deprecated),
      rerank: opts.rerank !== false,
    },
    dir,
  );
  console.log(`\nQ: ${question}\n${'='.repeat(60)}`);
  for (const [i, cited] of results.entries()) {
    const preview =
      cited.text.slice(0, 220).replace(/\n/g, ' ') + (cited.text.length > 220 ? '…' : '');
    console.log(`\n${formatCitation({ ...cited, text: preview }, i + 1)}`);
  }
}
