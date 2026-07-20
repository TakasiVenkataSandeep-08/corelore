import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BM25, tokenize, topN } from './bm25.js';

interface Goldens {
  tokenizer: { input: string; tokens: string[] }[];
}

const goldens = JSON.parse(
  readFileSync(new URL('../../test/fixtures/parity-goldens.json', import.meta.url), 'utf8'),
) as Goldens;

describe('tokenize (oracle parity)', () => {
  it.each(goldens.tokenizer.map((g) => [g.input, g.tokens] as const))(
    'tokenizes %j exactly like the oracle',
    (input, expected) => {
      expect(tokenize(input)).toEqual(expected);
    },
  );
});

describe('BM25 (rank_bm25 BM25Okapi parity)', () => {
  const corpus = [
    tokenize('the quick brown fox jumps over the lazy dog'),
    tokenize('never jump over the lazy dog quickly'),
    tokenize('the dog sat on the log'),
    tokenize('foxes are quick and brown'),
  ];
  const bm25 = new BM25(corpus);

  it('reproduces rank_bm25 scores exactly (hand-derived from the formula)', () => {
    // For "fox": appears in doc0 only → idf = ln(4-1+0.5) - ln(1+0.5) = ln(3.5)-ln(1.5)
    const idfFox = Math.log(3.5) - Math.log(1.5);
    const avgdl = (9 + 7 + 6 + 5) / 4;
    const expected0 = (idfFox * (1 * 2.5)) / (1 + 1.5 * (1 - 0.75 + (0.75 * 9) / avgdl));
    const scores = bm25.scores(tokenize('fox'));
    expect(scores[0]).toBeCloseTo(expected0, 12);
    expect(scores[1]).toBe(0);
    expect(scores[2]).toBe(0);
    expect(scores[3]).toBe(0);
  });

  it('floors negative IDF at epsilon * average IDF like rank_bm25', () => {
    // "the" appears in 3 of 4 docs → idf = ln(4-3+0.5) - ln(3+0.5) = ln(1.5/3.5) < 0
    // so its effective idf must be 0.25 * average_idf (computed over raw idfs), > 0.
    const scores = bm25.scores(tokenize('the'));
    expect(scores[0]).toBeGreaterThan(0);
    // doc3 has no "the"
    expect(scores[3]).toBe(0);
  });

  it('sums repeated query terms per occurrence', () => {
    const once = bm25.scores(tokenize('fox'));
    const twice = bm25.scores(tokenize('fox fox'));
    expect(twice[0]).toBeCloseTo((once[0] ?? 0) * 2, 12);
  });
});

describe('topN', () => {
  it('ranks descending with stable index tie-break', () => {
    expect(topN([0.1, 0.9, 0.9, 0.5, 0], 4)).toEqual([1, 2, 3, 0]);
  });
});
