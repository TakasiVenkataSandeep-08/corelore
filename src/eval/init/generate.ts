import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify } from 'yaml';
import { Index } from '../../core/index.js';
import { LocalEmbedder } from '../../core/dense.js';
import { CrossEncoderReranker } from '../../core/rerank.js';
import { buildLinkGraph } from '../../status/status.js';
import { searchWithMetadata } from '../../serve/format.js';
import { cacheGet, cachePut, cacheKey } from '../cache.js';
import { extractJson, makeComplete, resolveLlm } from '../llm.js';
import type { CompleteFn, LlmConfig } from '../llm.js';
import { sampleBatches } from './sample.js';
import type { Batch } from './sample.js';
import { reviewCandidates } from './review.js';
import type { Embedder } from '../../core/types.js';
import type { Reranker } from '../../core/rerank.js';

/** Bump deliberately when editing the prompts — invalidates the response cache. */
export const GEN_PROMPT_VERSION = 'gen-1';

export const GEN_SYSTEM_PROMPT = `You write golden retrieval-eval questions for a team knowledge base that is served to AI agents. Output STRICT JSON only: {"questions": [{"type": "...", "q": "...", "cites": ["..."], "answer": "...", "quote": "..."}]}. Rules:
1. Each question must be answerable ONLY from the provided documents.
2. Phrase questions the way a teammate would ask in chat — do NOT reuse the documents' headings or distinctive phrasing verbatim; paraphrase so lexical overlap with the source is low.
3. "cites" lists exactly the document path(s) whose text contains the answer — no more, no fewer. Paths must be copied character-for-character from the provided list.
4. "type" is one of "lookup" (single doc), "multihop" (requires BOTH docs of a listed pair — the answer synthesizes facts from each), "deprecation" (asks which option/table/API to use, where a deprecated alternative exists — the correct cite is the CANONICAL doc only, never the deprecated one).
5. "answer" is 1-3 sentences, factual, self-contained.
6. "quote" is a verbatim excerpt of at most 200 characters, copied exactly from one of the cited documents, that supports the answer.
Respond with the JSON object and nothing else.`;

export interface Candidate {
  type: 'lookup' | 'multihop' | 'deprecation';
  q: string;
  cites: string[];
  answer: string;
  quote: string;
  quote_verified: boolean;
  retrieval_check: 'pass' | 'fail';
  source: 'synthetic';
  gen_model: string;
  edited?: boolean;
}

export function buildUserPrompt(batch: Batch): string {
  const docs = batch.docs
    .map(
      (d) =>
        `<doc path="${d.rel}" status="${d.deprecated ? 'deprecated' : 'active'}">\n${d.excerpt}\n</doc>`,
    )
    .join('\n\n');
  const parts = [
    `Allowed cite paths (copy exactly): ${batch.docs.map((d) => d.rel).join(', ')}`,
    docs,
  ];
  if (batch.ask.multihop > 0) {
    parts.push(`Multihop pairs (each question must need BOTH): ${batch.multihopPairs.map(([a, b]) => `[${a} + ${b}]`).join(', ')}`);
  }
  if (batch.ask.deprecation > 0) {
    parts.push(`Deprecation pairs [canonical, deprecated]: ${batch.deprecationPairs.map(([a, b]) => `[${a}, ${b}]`).join(', ')}`);
  }
  parts.push(
    `Generate exactly ${batch.ask.lookup} lookup, ${batch.ask.multihop} multihop, ${batch.ask.deprecation} deprecation questions.`,
  );
  return parts.join('\n\n');
}

interface RawCandidate {
  type?: unknown;
  q?: unknown;
  cites?: unknown;
  answer?: unknown;
  quote?: unknown;
}

/** Validate one raw entry against the batch's allowed-path enum. Returns error strings. */
export function validateCandidate(raw: RawCandidate, allowed: Set<string>): string[] {
  const errors: string[] = [];
  if (raw.type !== 'lookup' && raw.type !== 'multihop' && raw.type !== 'deprecation') {
    errors.push(`type must be lookup|multihop|deprecation, got ${JSON.stringify(raw.type)}`);
  }
  if (typeof raw.q !== 'string' || raw.q.trim().length < 8) errors.push('q missing or too short');
  if (!Array.isArray(raw.cites) || raw.cites.length === 0) {
    errors.push('cites must be a non-empty array');
  } else {
    for (const c of raw.cites) {
      if (typeof c !== 'string' || !allowed.has(c)) {
        errors.push(`cite ${JSON.stringify(c)} is not in the allowed path list`);
      }
    }
  }
  if (typeof raw.answer !== 'string' || raw.answer.trim().length === 0) errors.push('answer missing');
  if (typeof raw.quote !== 'string') errors.push('quote missing');
  return errors;
}

const normalize = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

export function verifyQuote(quote: string, citedBodies: string[]): boolean {
  const needle = normalize(quote);
  if (!needle) return false;
  return citedBodies.some((b) => normalize(b).includes(needle));
}

async function generateBatch(
  batch: Batch,
  cfg: LlmConfig,
  complete: CompleteFn,
  log: (m: string) => void,
): Promise<RawCandidate[]> {
  const userPrompt = buildUserPrompt(batch);
  const key = cacheKey({
    kind: 'gen',
    model: cfg.model,
    prompt_version: GEN_PROMPT_VERSION,
    content: userPrompt,
  });
  const cached = cacheGet<RawCandidate[]>(key);
  if (cached) {
    log(`corelore: batch served from cache (${key.slice(0, 12)})`);
    return cached.response;
  }
  const allowed = new Set(batch.docs.map((d) => d.rel));
  let attemptPrompt = userPrompt;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await complete(attemptPrompt, { system: GEN_SYSTEM_PROMPT, maxTokens: 4000 });
    let parsed: unknown;
    try {
      parsed = extractJson(res.text);
    } catch (err) {
      if (attempt === 2) throw new Error(`corelore: model returned unparseable JSON (${String(err)})`);
      attemptPrompt = `${userPrompt}\n\nYour previous response was not valid JSON. Respond with ONLY the JSON object.`;
      continue;
    }
    const list = (parsed as { questions?: unknown }).questions;
    const raws = Array.isArray(list) ? (list as RawCandidate[]) : [];
    const errors = raws.flatMap((r, i) => validateCandidate(r, allowed).map((e) => `entry ${i + 1}: ${e}`));
    const valid = raws.filter((r) => validateCandidate(r, allowed).length === 0);
    if (errors.length === 0 || (attempt === 2 && valid.length > 0)) {
      cachePut(key, { kind: 'gen', model: cfg.model, promptVersion: GEN_PROMPT_VERSION }, valid);
      return valid;
    }
    if (attempt === 2) {
      cachePut(key, { kind: 'gen', model: cfg.model, promptVersion: GEN_PROMPT_VERSION }, valid);
      return valid;
    }
    // One repair retry, showing the model its validation errors (the portable
    // substitute for schema-enforced output).
    attemptPrompt = `${userPrompt}\n\nYour previous response had these problems — fix them and respond with corrected JSON only:\n${errors.join('\n')}`;
  }
  return [];
}

export interface InitOptions {
  count?: number;
  maxDocs?: number;
  exclude?: string[];
  llm?: string;
  llmModel?: string;
  llmBaseUrl?: string;
  llmKeyEnv?: string;
  out?: string;
  resume?: boolean;
  yes?: boolean;
  review?: boolean;
  rerank?: boolean;
  modelDir?: string;
}

export interface InitDeps {
  embedder?: Embedder;
  reranker?: Reranker | null;
  complete?: CompleteFn;
  confirm?: (prompt: string) => Promise<boolean>;
  ask?: (prompt: string) => Promise<string>;
  log?: (m: string) => void;
}

export async function runEvalInit(dir: string, opts: InitOptions = {}, deps: InitDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const cfg = resolveLlm(opts);
  // Access check FIRST — before any doc content is even read for sending.
  const complete = deps.complete ?? makeComplete(cfg, 'eval init');

  const outPath = opts.out ?? path.join(dir, 'evals', 'candidates.yaml');
  if (existsSync(outPath) && !opts.resume) {
    throw new Error(
      `corelore: ${outPath} already exists with pending candidates — review them with \`corelore eval approve\`, ` +
        `re-run with --resume to regenerate (cached batches are free), or pass --out <file>.`,
    );
  }

  const embedder = deps.embedder ?? new LocalEmbedder(opts.modelDir);
  const index = await Index.build(dir, embedder);
  const graph = buildLinkGraph(index.docs);
  const batches = sampleBatches(index.docs, graph, {
    count: opts.count ?? 30,
    maxDocs: opts.maxDocs ?? 40,
    exclude: opts.exclude ?? [],
  });
  const sampledDocs = batches.flatMap((b) => b.docs.map((d) => d.rel));
  const totalChars = batches.flatMap((b) => b.docs).reduce((s, d) => s + d.excerpt.length, 0);
  const tokensEst = Math.round(totalChars / 4);

  // ---- Consent gate: enumerated, before any API call ----
  const destination = cfg.provider.local
    ? `${cfg.provider.baseUrl} (LOCAL — nothing leaves this machine)`
    : cfg.provider.baseUrl;
  const consent = [
    `corelore eval init will send document excerpts to ${destination}:`,
    `  • ${sampledDocs.length} docs (excerpts, ≤2000 chars each):`,
    ...sampledDocs.map((r) => `      ${r}`),
    `  • model: ${cfg.model} · ~${tokensEst >= 1000 ? `${Math.round(tokensEst / 1000)}K` : tokensEst} input tokens${cfg.provider.name === 'nim' ? ' (NIM free-tier credits apply)' : ''}`,
    `  • responses are cached locally in ~/.cache/corelore/llm/ — re-runs are free`,
    `  • exclude sensitive docs with --exclude "<glob>"`,
  ].join('\n');
  log(consent);
  if (!opts.yes) {
    if (!process.stdin.isTTY && !deps.confirm) {
      throw new Error('corelore: consent required — re-run interactively or pass --yes to accept the disclosure above');
    }
    const confirm =
      deps.confirm ??
      (async (q: string) => {
        const { createInterface } = await import('node:readline/promises');
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question(q);
        rl.close();
        return answer.trim().toLowerCase() === 'y';
      });
    if (!(await confirm('Proceed? [y/N] '))) {
      log('corelore: aborted — nothing was sent.');
      return 1;
    }
  }

  // ---- Generate ----
  const reranker =
    deps.reranker !== undefined ? deps.reranker : opts.rerank === false ? null : new CrossEncoderReranker();
  const byRel = new Map(index.docs.map((d) => [d.rel, d]));
  const candidates: Candidate[] = [];
  for (const [i, batch] of batches.entries()) {
    log(`corelore: generating batch ${i + 1}/${batches.length} …`);
    const raws = await generateBatch(batch, cfg, complete, log);
    for (const raw of raws) {
      const cites = (raw.cites as string[]).map(String);
      const citedBodies = cites.map((c) => byRel.get(c)?.body ?? '');
      const cited = await searchWithMetadata(index, raw.q as string, 5, new Date(), reranker);
      const got = [...new Set(cited.map((c) => c.doc))];
      candidates.push({
        type: raw.type as Candidate['type'],
        q: raw.q as string,
        cites,
        answer: raw.answer as string,
        quote: raw.quote as string,
        quote_verified: verifyQuote(raw.quote as string, citedBodies),
        retrieval_check: cites.every((c) => got.includes(c)) ? 'pass' : 'fail',
        source: 'synthetic',
        gen_model: cfg.model,
      });
    }
  }
  if (candidates.length === 0) {
    throw new Error('corelore: the model produced no valid candidates — try a different --llm-model');
  }

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, stringify(candidates));
  const passing = candidates.filter((c) => c.retrieval_check === 'pass').length;
  log(
    `\ncorelore: generated ${candidates.length} candidates → ${outPath}\n` +
      `  retrieval check: ${passing} pass / ${candidates.length - passing} fail · ` +
      `quotes verified: ${candidates.filter((c) => c.quote_verified).length}/${candidates.length}\n` +
      `  NONE of these are live evals until a human approves each one.`,
  );

  if (!deps.embedder) {
    const { Telemetry } = await import('../../telemetry/telemetry.js');
    new Telemetry().emit(
      'eval_init',
      { docs_sampled: sampledDocs.length, candidates: candidates.length, ms: 0 },
      dir,
    );
  }

  if (opts.review !== false && (process.stdin.isTTY || deps.ask)) {
    return reviewCandidates(dir, { candidates: outPath }, deps);
  }
  log(`review them now with: corelore eval approve ${dir}`);
  return 0;
}
