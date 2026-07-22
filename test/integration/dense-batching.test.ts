import { describe, expect, it } from 'vitest';
import { dot, LocalEmbedder } from '../../src/core/dense.js';

// ADR-021: length-aware batching must be lossless on the real model — sorting
// inputs by length and scattering results back to input order must produce
// bit-identical (up to float noise) vectors versus embedding each text alone.
describe('length-aware batching (real model)', () => {
  it('mixed-length batch matches per-text single embeds, in input order', async () => {
    const embedder = new LocalEmbedder();

    // Interleave short and long texts so sorting-by-length actually reorders
    // them relative to input order — this is the case that would fail if the
    // scatter-back-to-input-order step were wrong.
    const texts = [
      'short one',
      'a'.repeat(2500),
      'short two',
      'b'.repeat(2400),
      'short three',
      'c'.repeat(2600),
      'short four',
    ];

    const mixed = await embedder.embed(texts);
    expect(mixed.length).toBe(texts.length);

    const singles: Float32Array[] = [];
    for (const t of texts) {
      const [v] = await embedder.embed([t]);
      singles.push(v!);
    }

    let maxOneMinusCos = 0;
    for (let i = 0; i < texts.length; i++) {
      expect(mixed[i]!.length).toBe(singles[i]!.length);
      const cos = dot(mixed[i]!, singles[i]!); // both L2-normalized already
      maxOneMinusCos = Math.max(maxOneMinusCos, 1 - cos);
      expect(cos).toBeGreaterThanOrEqual(1 - 1e-6);
    }
    // eslint-disable-next-line no-console
    console.error(`corelore: max |1 - cos| across ${texts.length} texts = ${maxOneMinusCos}`);
  }, 300_000);
});
