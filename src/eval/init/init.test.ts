import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { tokenize } from '../../core/bm25.js';
import { normalizeVec } from '../../core/dense.js';
import { loadDocs } from '../../core/index.js';
import { buildLinkGraph } from '../../status/status.js';
import { loadGoldens } from '../schema.js';
import { excerptDoc, globToRegex, isExcluded, sampleBatches } from './sample.js';
import {
  GEN_SYSTEM_PROMPT,
  buildUserPrompt,
  runEvalInit,
  validateCandidate,
  verifyQuote,
} from './generate.js';
import { reviewCandidates } from './review.js';
import type { Embedder } from '../../core/types.js';
import type { CompleteFn } from '../llm.js';

class HashEmbedder implements Embedder {
  readonly id = 'hash-embedder-for-tests';
  embed(texts: string[]): Promise<Float32Array[]> {
    return Promise.resolve(
      texts.map((t) => {
        const v = new Float32Array(64).fill(1e-6);
        for (const tok of tokenize(t)) {
          const h = createHash('sha256').update(tok).digest();
          const slot = (h[0] ?? 0) % 64;
          v[slot] = (v[slot] ?? 0) + 1;
        }
        return normalizeVec(v);
      }),
    );
  }
}

let dir: string;
let cache: string;

const doc = (body: string) => `---\ntitle: T\n---\n${body}`;
const longBody = (topic: string) =>
  `# Overview\n${topic} `.padEnd(300, `${topic} details `) +
  `\n# Usage\nuse ${topic} like this with many words `.padEnd(300, 'x ');

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-init-'));
  cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-init-cache-'));
  process.env['CORELORE_CACHE_DIR'] = cache;
  mkdirSync(path.join(dir, 'evals'), { recursive: true });
  writeFileSync(path.join(dir, 'alpha.md'), doc(longBody('apples orchard fruit')));
  writeFileSync(
    path.join(dir, 'beta.md'),
    `---\ntitle: B\n---\n# Overview\nSee [alpha](/alpha.md) for fruit. carrots crunchy vegetables ${'roots '.repeat(80)}`,
  );
  writeFileSync(
    path.join(dir, 'legacy.md'),
    `---\ntitle: L\nstatus: deprecated\n---\n# Overview\nold apples data lives here do not use ${'legacy '.repeat(80)}`,
  );
});

afterEach(() => {
  delete process.env['CORELORE_CACHE_DIR'];
  rmSync(dir, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

describe('sample', () => {
  it('globToRegex/isExcluded: * stays in a directory, ** crosses', () => {
    expect(isExcluded('secrets/a.md', ['secrets/**'])).toBe(true);
    expect(isExcluded('a/b/c.md', ['a/*.md'])).toBe(false);
    expect(isExcluded('a/b/c.md', ['a/**'])).toBe(true);
    expect(globToRegex('*.md').test('top.md')).toBe(true);
  });

  it('is deterministic and extracts multihop + deprecation pairs', () => {
    const docs = loadDocs(dir, () => {});
    const graph = buildLinkGraph(docs);
    const opts = { count: 6, maxDocs: 10, exclude: [] };
    const b1 = sampleBatches(docs, graph, opts);
    const b2 = sampleBatches(docs, graph, opts);
    expect(JSON.stringify(b1)).toBe(JSON.stringify(b2)); // no randomness anywhere
    const all = b1[0];
    expect(all?.multihopPairs).toContainEqual(['beta.md', 'alpha.md']);
    expect(all?.deprecationPairs.some(([, dep]) => dep === 'legacy.md')).toBe(true);
  });

  it('excerpts are capped and carry heading context', () => {
    const docs = loadDocs(dir, () => {});
    const alpha = docs.find((d) => d.rel === 'alpha.md');
    const e = excerptDoc(alpha!, 100);
    expect(e.length).toBeLessThanOrEqual(100);
    expect(e).toContain('Overview');
  });

  it('errors loudly when everything is excluded', () => {
    const docs = loadDocs(dir, () => {});
    expect(() => sampleBatches(docs, buildLinkGraph(docs), { count: 5, maxDocs: 10, exclude: ['**'] })).toThrow(
      /every usable doc was excluded/,
    );
  });
});

describe('generate validation', () => {
  const allowed = new Set(['a.md', 'b.md']);

  it('rejects cites outside the allowed enum — hallucinated paths cannot survive', () => {
    const errs = validateCandidate(
      { type: 'lookup', q: 'a valid question?', cites: ['ghost.md'], answer: 'x', quote: 'y' },
      allowed,
    );
    expect(errs.some((e) => e.includes('ghost.md'))).toBe(true);
    expect(
      validateCandidate(
        { type: 'lookup', q: 'a valid question?', cites: ['a.md'], answer: 'x', quote: 'y' },
        allowed,
      ),
    ).toEqual([]);
  });

  it('verifyQuote is whitespace/case tolerant and rejects fabrications', () => {
    expect(verifyQuote('Carrots   CRUNCHY', ['some carrots crunchy vegetables'])).toBe(true);
    expect(verifyQuote('completely fabricated', ['some carrots crunchy'])).toBe(false);
  });

  it('buildUserPrompt lists allowed paths and quotas', () => {
    const docs = loadDocs(dir, () => {});
    const batches = sampleBatches(docs, buildLinkGraph(docs), { count: 6, maxDocs: 10, exclude: [] });
    const prompt = buildUserPrompt(batches[0]!);
    expect(prompt).toContain('Allowed cite paths');
    expect(prompt).toContain('alpha.md');
    expect(prompt).toMatch(/Generate exactly \d+ lookup/);
    expect(GEN_SYSTEM_PROMPT).toContain('paraphrase'); // anti-rubber-stamp rule present
  });
});

describe('runEvalInit end-to-end (mocked LLM)', () => {
  const mockComplete = (payload: unknown): { fn: CompleteFn; tracker: { calls: number } } => {
    const tracker = { calls: 0 };
    const fn: CompleteFn = async () => {
      tracker.calls++;
      return { text: JSON.stringify(payload), usage: { input: 10, output: 10 } };
    };
    return { fn, tracker };
  };

  it('consent gate: declining sends NOTHING', async () => {
    const { fn, tracker } = mockComplete({ questions: [] });
    const code = await runEvalInit(
      dir,
      { count: 4 },
      {
        embedder: new HashEmbedder(),
        reranker: null,
        complete: fn,
        confirm: async () => false,
        log: () => {},
      },
    );
    expect(code).toBe(1);
    expect(tracker.calls).toBe(0);
    expect(existsSync(path.join(dir, 'evals', 'candidates.yaml'))).toBe(false);
  });

  it('generates, self-validates, writes provenance-marked candidates that eval runs ignore', async () => {
    const { fn: complete } = mockComplete({
      questions: [
        {
          type: 'lookup',
          q: 'where do the orchard fruits live?',
          cites: ['alpha.md'],
          answer: 'In alpha.md.',
          quote: 'apples orchard fruit',
        },
        {
          type: 'lookup',
          q: 'made up cite should be dropped?',
          cites: ['nope.md'],
          answer: 'x',
          quote: 'y',
        },
      ],
    });
    const logs: string[] = [];
    const code = await runEvalInit(
      dir,
      { count: 4, yes: true, review: false },
      { embedder: new HashEmbedder(), reranker: null, complete, log: (m) => logs.push(m) },
    );
    expect(code).toBe(0);
    const candidates = parse(readFileSync(path.join(dir, 'evals', 'candidates.yaml'), 'utf8')) as {
      q: string;
      source: string;
      quote_verified: boolean;
      retrieval_check: string;
    }[];
    expect(candidates.every((c) => c.source === 'synthetic')).toBe(true);
    expect(candidates.some((c) => c.q.includes('made up'))).toBe(false); // invalid cite dropped
    expect(candidates[0]?.quote_verified).toBe(true);
    expect(['pass', 'fail']).toContain(candidates[0]?.retrieval_check);
    // consent disclosure enumerated the docs
    expect(logs.join('\n')).toContain('alpha.md');
    // and the pending candidates are NOT goldens
    expect(() => loadGoldens(dir)).toThrow(/no golden questions/);
  });

  it('refuses to clobber pending candidates without --resume', async () => {
    writeFileSync(path.join(dir, 'evals', 'candidates.yaml'), '[]');
    await expect(
      runEvalInit(dir, { yes: true }, { embedder: new HashEmbedder(), reranker: null, complete: mockComplete({ questions: [] }).fn, log: () => {} }),
    ).rejects.toThrow(/already exists/);
  });
});

describe('reviewCandidates (scripted keypresses)', () => {
  const seed = () => {
    writeFileSync(
      path.join(dir, 'evals', 'candidates.yaml'),
      JSON.stringify([
        {
          type: 'lookup',
          q: 'first question?',
          cites: ['alpha.md'],
          answer: 'A.',
          quote: 'q',
          quote_verified: true,
          retrieval_check: 'pass',
          source: 'synthetic',
          gen_model: 'test-model',
        },
        {
          type: 'lookup',
          q: 'second question?',
          cites: ['beta.md'],
          answer: 'B.',
          quote: 'q',
          quote_verified: false,
          retrieval_check: 'fail',
          source: 'synthetic',
          gen_model: 'test-model',
        },
      ]),
    );
  };

  it('approve moves entries with provenance; skip/quit persist state', async () => {
    seed();
    const keys = ['a', 'q'];
    await reviewCandidates(dir, {}, { ask: async () => keys.shift() ?? 'q', log: () => {} });
    const approved = parse(readFileSync(path.join(dir, 'evals', 'synthetic.yaml'), 'utf8')) as {
      q: string;
      source: string;
      approved_at: string;
      gen_model: string;
    }[];
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({ q: 'first question?', source: 'synthetic', gen_model: 'test-model' });
    expect(approved[0]?.approved_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const pending = parse(readFileSync(path.join(dir, 'evals', 'candidates.yaml'), 'utf8')) as unknown[];
    expect(pending).toHaveLength(1);
    // approved synthetic entries ARE goldens now
    expect(loadGoldens(dir).map((g) => g.q)).toEqual(['first question?']);
  });

  it('edit rewrites the question and marks it edited on approval', async () => {
    seed();
    const keys = ['e', 'better question?', 'a', 'q'];
    await reviewCandidates(dir, {}, { ask: async () => keys.shift() ?? 'q', log: () => {} });
    const approved = parse(readFileSync(path.join(dir, 'evals', 'synthetic.yaml'), 'utf8')) as {
      q: string;
      edited?: boolean;
    }[];
    expect(approved[0]?.q).toBe('better question?');
    expect(approved[0]?.edited).toBe(true);
  });
});
