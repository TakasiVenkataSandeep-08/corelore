import { describe, expect, it } from 'vitest';
import { DEPRECATION_PENALTY, formatCitation, toCitedChunk } from './format.js';
import type { Chunk, Doc } from '../core/types.js';

const chunk: Chunk = { doc: 'tables/orders_legacy.md', text: 'old rows', indexText: '', loc: 'Overview' };
const deprecatedDoc: Doc = {
  rel: 'tables/orders_legacy.md',
  fm: {
    title: 'Orders (legacy)',
    status: 'deprecated',
    owner: 'data-team',
    verified_at: '2026-01-01',
  },
  body: 'old rows',
};

describe('toCitedChunk', () => {
  it('carries doc, heading, status, owner, verified_at and computed age', () => {
    const c = toCitedChunk(chunk, deprecatedDoc, 0.9, new Date('2026-07-19T00:00:00Z'));
    expect(c).toMatchObject({
      doc: 'tables/orders_legacy.md',
      heading: 'Overview',
      status: 'deprecated',
      owner: 'data-team',
      verified_at: '2026-01-01',
      deprecated: true,
    });
    expect(c.age_days).toBe(199);
    expect(c.warning).toContain('⚠ DEPRECATED');
  });

  it('falls back to timestamp frontmatter for the date and marks non-deprecated cleanly', () => {
    const doc: Doc = { rel: 'a.md', fm: { timestamp: '2026-06-20T00:00:00Z' }, body: '' };
    const c = toCitedChunk({ ...chunk, doc: 'a.md' }, doc, 1, new Date('2026-06-25T00:00:00Z'));
    expect(c.deprecated).toBe(false);
    expect(c.warning).toBeUndefined();
    expect(c.date).toBe('2026-06-20T00:00:00Z');
    expect(c.age_days).toBe(5);
  });
});

describe('formatCitation', () => {
  it('shows the ⚠ flag and metadata line in-band', () => {
    const c = toCitedChunk(chunk, deprecatedDoc, 0.9, new Date('2026-07-19T00:00:00Z'));
    const s = formatCitation(c, 1);
    expect(s).toContain('#1  tables/orders_legacy.md > Overview  ⚠ DEPRECATED');
    expect(s).toContain('status: deprecated');
    expect(s).toContain('owner: data-team');
    expect(s).toContain('old rows');
  });
});

describe('DEPRECATION_PENALTY', () => {
  it('is the locked 0.5 from ARCHITECTURE.md', () => {
    expect(DEPRECATION_PENALTY).toBe(0.5);
  });
});
