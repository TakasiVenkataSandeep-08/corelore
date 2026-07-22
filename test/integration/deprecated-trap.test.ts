import { describe, expect, it } from 'vitest';
import { LocalEmbedder } from '../../src/core/dense.js';
import { Index } from '../../src/core/index.js';
import { searchWithMetadata } from '../../src/serve/format.js';

// The measured deprecated-table trap, verbatim, against the real corpus + model.
describe('deprecated trap (real model, benchmark/corpus)', () => {
  it('includes tables/orders.md, flags every orders_legacy chunk, and down-weights it', async () => {
    const index = await Index.build('benchmark/corpus', new LocalEmbedder());
    const query = 'Which table should I use for order data?';

    const results = await searchWithMetadata(index, query, 5);
    const docs = results.map((r) => r.doc);
    expect(docs).toContain('tables/orders.md');

    // Rank-penalized, never filtered: legacy chunks still surface (just lower),
    // and every one of them carries the machine + human flags in-band.
    const wide = await searchWithMetadata(index, query, 10);
    const legacy = wide.filter((r) => r.doc === 'tables/orders_legacy.md');
    expect(legacy.length).toBeGreaterThan(0);
    for (const r of [...legacy, ...results.filter((r) => r.deprecated)]) {
      expect(r.deprecated).toBe(true);
      expect(r.warning).toContain('⚠ DEPRECATED');
      expect(r.status).toBe('deprecated');
    }

    // Ordering vs the no-penalty run: without the down-weight the deprecated
    // table ranks #1 (finding F5); with it the canonical doc must come first.
    const noPenalty = await index.hybridScored(query);
    const first = noPenalty[0]?.chunk.doc;
    expect(first).toBe('tables/orders_legacy.md'); // the trap is real
    expect(results[0]?.doc).toBe('tables/orders.md'); // and the penalty defuses it
  }, 300_000);
});
