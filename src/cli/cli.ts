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
  .option('--watch', 're-index automatically when files in the folder change (long-running serve)')
  .action(async (dir: string, opts: { modelDir?: string; rerank: boolean; watch?: boolean }) => {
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
    // Reused across the initial build and every `--watch` rebuild so the
    // model is only loaded once.
    const embedder = new LocalEmbedder(opts.modelDir);
    const rebuild = (): ReturnType<typeof Index.build> => Index.build(dir, embedder);
    // Build behind the transport so `initialize` answers instantly even on a
    // cold start (model download) — MCP clients time out otherwise.
    const index = rebuild();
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
      watch: opts.watch,
      watchDir: dir,
      rebuild,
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
  .description('Golden-question tests for a knowledge folder: run (default), init, approve');

const evalCmd = program.commands.find((c) => c.name() === 'eval');
if (!evalCmd) throw new Error('corelore: internal CLI wiring error');

evalCmd
  .command('run', { isDefault: true })
  .description('Run golden-question tests (evals/*.yaml); CI-friendly exit codes')
  .argument('<dir>', 'folder of markdown with an evals/ directory')
  .option('--evals <path>', 'evals file or directory (default: <dir>/evals)')
  .option('--baseline <file>', 'baseline results to diff against (default: <dir>/evals/baseline.json)')
  .option('--update-baseline', 'write the current results as the new baseline (the only write into your folder, explicit)', false)
  .option('--no-rerank', 'disable the cross-encoder reranker')
  .option('--model-dir <dir>', 'embedding model cache directory')
  .option('--grounded', 'also score LLM-judged Grounded Accuracy on questions with an `answer:` field (opt-in; report-only)', false)
  .option('--llm <preset>', 'LLM provider for --grounded: nim | ollama | openai (default nim)', 'nim')
  .option('--llm-model <id>', 'answerer model id')
  .option('--llm-base-url <url>', 'any OpenAI-compatible endpoint (overrides --llm)')
  .option('--llm-key-env <var>', 'env var holding the key for --llm-base-url')
  .option('--judge-model <id>', 'judge model id (default: same as answerer; a different model reduces self-preference)')
  .option('--grounded-gate <pct>', 'exit 1 when Grounded Accuracy falls below this percentage (conscious CI opt-in)')
  .option('--audit <n>', 'spot-audit sample size printed for human judge-verification', '5')
  .option('--yes', 'accept the --grounded data-disclosure non-interactively', false)
  .option('--format <fmt>', 'text | github (GitHub Actions ::error annotations)', 'text')
  .option('--badge <file>', 'write a shields.io endpoint badge (refuses below the human-review floor)')
  .option('--check-lock', 'warn when the corpus/toolchain drifts from corelore.lock', false)
  .option('--strict', 'with --check-lock, exit 1 on drift', false)
  .action(
    async (
      dir: string,
      opts: {
        evals?: string;
        baseline?: string;
        updateBaseline: boolean;
        rerank: boolean;
        modelDir?: string;
        grounded: boolean;
        llm: string;
        llmModel?: string;
        llmBaseUrl?: string;
        llmKeyEnv?: string;
        judgeModel?: string;
        groundedGate?: string;
        audit: string;
        yes: boolean;
        format: string;
        badge?: string;
        checkLock: boolean;
        strict: boolean;
      },
    ) => {
      const { runEval } = await import('./eval.js');
      process.exitCode = await runEval(dir, {
        ...opts,
        format: opts.format === 'github' ? 'github' : 'text',
        groundedGate: opts.groundedGate !== undefined ? Number(opts.groundedGate) : undefined,
        audit: opts.audit === '0' ? 0 : positiveInt(opts.audit, '--audit'),
      });
    },
  );

evalCmd
  .command('init')
  .description('Generate candidate golden questions with an LLM (opt-in; requires your approval before any become evals)')
  .argument('<dir>', 'folder of markdown')
  .option('--count <n>', 'target candidate count', '30')
  .option('--max-docs <n>', 'cap on docs whose excerpts are sent to the LLM', '40')
  .option('--llm <preset>', 'nim | ollama | openai (default nim; NIM has free trial credits)', 'nim')
  .option('--llm-model <id>', 'model id (default for nim: meta/llama-3.3-70b-instruct)')
  .option('--llm-base-url <url>', 'any OpenAI-compatible endpoint (overrides --llm)')
  .option('--llm-key-env <var>', 'env var holding the key for --llm-base-url')
  .option('--exclude <glob...>', 'doc globs never sent to the LLM')
  .option('--out <file>', 'candidates file (default <dir>/evals/candidates.yaml)')
  .option('--resume', 'regenerate over an existing candidates file (cached batches are free)', false)
  .option('--yes', 'accept the data-disclosure prompt non-interactively', false)
  .option('--no-review', 'generate only; review later with `corelore eval approve`')
  .option('--no-rerank', 'disable the cross-encoder reranker')
  .option('--model-dir <dir>', 'embedding model cache directory')
  .action(async (dir: string, opts: Record<string, unknown>) => {
    const { runEvalInit } = await import('../eval/init/generate.js');
    process.exitCode = await runEvalInit(dir, {
      count: positiveInt(String(opts['count']), '--count'),
      maxDocs: positiveInt(String(opts['maxDocs']), '--max-docs'),
      llm: opts['llm'] as string,
      llmModel: opts['llmModel'] as string | undefined,
      llmBaseUrl: opts['llmBaseUrl'] as string | undefined,
      llmKeyEnv: opts['llmKeyEnv'] as string | undefined,
      exclude: (opts['exclude'] as string[] | undefined) ?? [],
      out: opts['out'] as string | undefined,
      resume: opts['resume'] as boolean,
      yes: opts['yes'] as boolean,
      review: opts['review'] as boolean,
      rerank: opts['rerank'] as boolean,
      modelDir: opts['modelDir'] as string | undefined,
    });
  });

evalCmd
  .command('approve')
  .description('Review pending synthetic candidates one by one (the only path to live evals)')
  .argument('<dir>', 'folder of markdown')
  .option('--candidates <file>', 'candidates file (default <dir>/evals/candidates.yaml)')
  .action(async (dir: string, opts: { candidates?: string }) => {
    const { reviewCandidates } = await import('../eval/init/review.js');
    process.exitCode = await reviewCandidates(dir, opts);
  });

program
  .command('lock')
  .description('Write corelore.lock — a corpus + toolchain fingerprint for reproducible evals (unsigned)')
  .argument('<dir>', 'folder of markdown')
  .action(async (dir: string) => {
    const { runLock } = await import('./lock.js');
    process.exitCode = runLock(dir);
  });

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
