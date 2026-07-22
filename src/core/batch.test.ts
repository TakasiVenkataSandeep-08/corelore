import { describe, expect, it } from 'vitest';
import { planLengthAwareBatches } from './batch.js';

function randomLengths(n: number, max = 3000): number[] {
  return Array.from({ length: n }, () => 1 + Math.floor(Math.random() * max));
}

const OPTS = { maxPaddedChars: 64 * 2000, maxCount: 256 };

describe('planLengthAwareBatches', () => {
  it('returns [] for empty input', () => {
    expect(planLengthAwareBatches([], OPTS)).toEqual([]);
  });

  it('permutation completeness: every index appears exactly once', () => {
    for (const n of [0, 1, 5, 200]) {
      const lengths = randomLengths(n);
      const batches = planLengthAwareBatches(lengths, OPTS);
      const flat = batches.flat();
      const seen = new Set(flat);
      expect(flat.length).toBe(lengths.length);
      expect(seen.size).toBe(lengths.length);
      for (let i = 0; i < lengths.length; i++) expect(seen.has(i)).toBe(true);
    }
  });

  it('respects the count cap and padded-area budget for every batch', () => {
    const lengths = randomLengths(500, 5000);
    const batches = planLengthAwareBatches(lengths, OPTS);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(OPTS.maxCount);
      const maxLen = Math.max(...batch.map((i) => lengths[i]!));
      const padded = batch.length * maxLen;
      expect(padded <= OPTS.maxPaddedChars || batch.length === 1).toBe(true);
    }
  });

  it('a single oversized item still forms its own one-item batch', () => {
    const lengths = [10, 20, OPTS.maxPaddedChars + 1, 30];
    const batches = planLengthAwareBatches(lengths, OPTS);
    const flat = batches.flat();
    expect(new Set(flat).size).toBe(lengths.length);
    const oversizedIdx = 2;
    const containing = batches.find((b) => b.includes(oversizedIdx));
    expect(containing).toEqual([oversizedIdx]);
  });

  it('flattened order is non-decreasing by length', () => {
    const lengths = randomLengths(200);
    const batches = planLengthAwareBatches(lengths, OPTS);
    const flatLengths = batches.flat().map((i) => lengths[i]!);
    for (let i = 1; i < flatLengths.length; i++) {
      expect(flatLengths[i]!).toBeGreaterThanOrEqual(flatLengths[i - 1]!);
    }
  });

  it('is deterministic across calls', () => {
    const lengths = randomLengths(200);
    const a = planLengthAwareBatches(lengths, OPTS);
    const b = planLengthAwareBatches(lengths, OPTS);
    expect(a).toEqual(b);
  });

  it('deterministic tie-break by original index for equal lengths', () => {
    const lengths = [5, 5, 5, 5];
    const batches = planLengthAwareBatches(lengths, OPTS);
    expect(batches.flat()).toEqual([0, 1, 2, 3]);
  });

  it('scatter correctness: batching+scattering equals naive input-order embed', () => {
    // Fake, pure, deterministic "embed": a vector derived from the text itself.
    const fakeEmbed = (text: string): number[] => {
      let h = 0;
      for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
      return [h, text.length];
    };

    // Mixed-length input constructed so sorting-by-length actually reorders:
    // interleave long and short strings.
    const texts = [
      'x'.repeat(50), // 0: medium
      'y'.repeat(5), // 1: short
      'z'.repeat(2500), // 2: long
      'w'.repeat(3), // 3: very short
      'v'.repeat(1200), // 4: medium-long
      'u'.repeat(2500), // 5: long
      'ttt', // 6: very short
    ];
    const lengths = texts.map((t) => t.length);
    const batches = planLengthAwareBatches(lengths, { maxPaddedChars: 64 * 2000, maxCount: 3 });

    // Sanity: sorting really did reorder relative to input order.
    const flat = batches.flat();
    expect(flat).not.toEqual(texts.map((_, i) => i));

    // Simulate: "embed" each batch (in plan order), then scatter results
    // back into an array indexed by ORIGINAL position.
    const out = new Array<number[]>(texts.length);
    for (const batch of batches) {
      const batchTexts = batch.map((i) => texts[i]!);
      const embedded = batchTexts.map(fakeEmbed); // row order == batch order
      batch.forEach((origIdx, row) => {
        out[origIdx] = embedded[row]!;
      });
    }

    const naive = texts.map(fakeEmbed);
    expect(out).toEqual(naive);
  });
});
