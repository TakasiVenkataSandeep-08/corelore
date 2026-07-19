#!/usr/bin/env node
import { Command } from 'commander';
import { VERSION } from '../version.js';

const program = new Command();

program.name('corelore').description('Cited, freshness-aware answers over any folder of markdown.');
program.version(VERSION);

program
  .command('serve')
  .description('Serve a markdown folder over MCP (stdio)')
  .argument('<dir>', 'folder of markdown to serve')
  .option('--model-dir <dir>', 'embedding model cache directory')
  .option('--no-rerank', 'disable the cross-encoder reranker')
  .action(async (dir: string, opts: { modelDir?: string; rerank: boolean }) => {
    const [{ LocalEmbedder }, { Index }, { serveStdio }, { CrossEncoderReranker }, telem] =
      await Promise.all([
        import('../core/dense.js'),
        import('../core/index.js'),
        import('../serve/mcp.js'),
        import('../core/rerank.js'),
        import('../telemetry/telemetry.js'),
      ]);
    const { classifyQuery } = await import('../telemetry/classify.js');
    const telemetry = new telem.Telemetry();
    const hint = telemetry.serveConsentHint();
    if (hint) console.error(hint);
    // Build behind the transport so `initialize` answers instantly even on a
    // cold start (model download) — MCP clients time out otherwise.
    const index = Index.build(dir, new LocalEmbedder(opts.modelDir));
    void index
      .then((idx) =>
        telemetry.emit(
          'index_built',
          {
            docs: idx.stats.docs,
            tokens_est: idx.stats.tokensEst,
            ms: idx.stats.ms,
            cache_hit: idx.stats.cacheHit,
          },
          dir,
        ),
      )
      .catch(() => {}); // build errors surface via serveStdio's await
    await serveStdio(index, {
      reranker: opts.rerank ? new CrossEncoderReranker() : null,
      onQuery: ({ latencyMs, k, deprecatedFlagShown, query }) =>
        telemetry.emit(
          'query',
          {
            type: classifyQuery(query),
            latency_ms: latencyMs,
            k,
            deprecated_flag_shown: deprecatedFlagShown,
            rerank: opts.rerank,
          },
          dir,
        ),
    });
  });

program
  .command('ask')
  .description('Ask a question against a markdown folder, get cited chunks')
  .argument('<dir>', 'folder of markdown')
  .argument('<question>', 'the question')
  .option('-k, --top <n>', 'number of chunks to return', '5')
  .option('--model-dir <dir>', 'embedding model cache directory')
  .option('--no-rerank', 'disable the cross-encoder reranker')
  .action(
    async (dir: string, question: string, opts: { top: string; modelDir?: string; rerank: boolean }) => {
      const { runAsk } = await import('./ask.js');
      await runAsk(dir, question, {
        k: positiveInt(opts.top, '--top'),
        modelDir: opts.modelDir,
        rerank: opts.rerank,
      });
    },
  );

program
  .command('status')
  .description('Report stale docs, broken links, orphans, deprecated-but-linked')
  .argument('<dir>', 'folder of markdown')
  .option('--strict', 'exit 1 when there are findings (default: report only)', false)
  .option('--stale-days <n>', 'staleness threshold in days', '180')
  .action(async (dir: string, opts: { strict: boolean; staleDays: string }) => {
    const { runStatus, formatReport } = await import('../status/status.js');
    const { Telemetry } = await import('../telemetry/telemetry.js');
    const report = runStatus(dir, { staleDays: positiveInt(opts.staleDays, '--stale-days') });
    console.log(formatReport(report));
    const count = (kind: string): number => report.findings.filter((f) => f.kind === kind).length;
    new Telemetry().emit(
      'status_run',
      { stale: count('stale'), broken_links: count('broken-link'), orphans: count('orphan') },
      dir,
    );
    if (opts.strict && report.findings.length > 0) process.exitCode = 1;
  });

program
  .command('bench')
  .description('Run the retrieval benchmark against benchmark/corpus')
  .option('--assert', 'exit non-zero on threshold breach (see benchmark/BENCHMARK.md)', false)
  .option('--corpus <dir>', 'benchmark corpus directory', 'benchmark/corpus')
  .option('--evals <file>', 'gold questions file', 'benchmark/evals.json')
  .option('--out <file>', 'results output file', 'results-local.json')
  .option('--model-dir <dir>', 'embedding model cache directory')
  .option('--no-rerank', 'disable the cross-encoder reranker')
  .action(
    async (opts: {
      assert: boolean;
      corpus: string;
      evals: string;
      out: string;
      modelDir?: string;
      rerank: boolean;
    }) => {
      const { runBench } = await import('./bench.js');
      process.exitCode = await runBench(opts);
    },
  );

program
  .command('eval')
  .description('Run golden-question tests (evals/*.yaml) against a knowledge folder; CI-friendly exit codes')
  .argument('<dir>', 'folder of markdown with an evals/ directory')
  .option('--evals <path>', 'evals file or directory (default: <dir>/evals)')
  .option('--baseline <file>', 'baseline results to diff against (default: <dir>/evals/baseline.json)')
  .option('--update-baseline', 'write the current results as the new baseline (the only write into your folder, explicit)', false)
  .option('--no-rerank', 'disable the cross-encoder reranker')
  .option('--model-dir <dir>', 'embedding model cache directory')
  .action(
    async (
      dir: string,
      opts: { evals?: string; baseline?: string; updateBaseline: boolean; rerank: boolean; modelDir?: string },
    ) => {
      const { runEval } = await import('./eval.js');
      process.exitCode = await runEval(dir, opts);
    },
  );

program
  .command('telemetry')
  .description('Manage opt-in, content-free telemetry (default OFF; see TELEMETRY.md)')
  .argument('[action]', 'on | off | status', 'status')
  .action(async (action: string) => {
    const { Telemetry } = await import('../telemetry/telemetry.js');
    const telemetry = new Telemetry();
    switch (action) {
      case 'on':
        console.log(telemetry.enable());
        break;
      case 'off':
        console.log(telemetry.disable());
        break;
      case 'status':
        console.log(telemetry.statusLine());
        console.log(telemetry.maybeUpload());
        break;
      default:
        console.error(`corelore telemetry: unknown action "${action}" — use on | off | status`);
        process.exitCode = 1;
    }
  });

/** Positive-integer CLI option, or a loud actionable error. */
export function positiveInt(value: string, flag: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${flag} must be a positive integer, got "${value}"`);
  }
  return n;
}

program.parseAsync().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(msg.startsWith('corelore:') ? msg : `corelore: ${msg}`);
  process.exitCode = 1;
});
