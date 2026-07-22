import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chunkDoc, MAX_SECTION_CHARS, windowize } from './chunk.js';
import { parseMarkdown } from './parse.js';

interface Goldens {
  chunk_orders: {
    fm: Record<string, string>;
    chunks: { doc: string; text: string; index_text: string; loc: string }[];
  };
}

const goldens = JSON.parse(
  readFileSync(new URL('../../test/fixtures/parity-goldens.json', import.meta.url), 'utf8'),
) as Goldens;

describe('chunkDoc (oracle parity)', () => {
  it('matches the oracle golden for benchmark/corpus/tables/orders.md', () => {
    const raw = readFileSync(
      new URL('../../benchmark/corpus/tables/orders.md', import.meta.url),
      'utf8',
    );
    const { fm, body } = parseMarkdown(raw);
    expect(fm).toEqual(goldens.chunk_orders.fm);
    const chunks = chunkDoc({ rel: 'tables/orders.md', fm, body });
    expect(
      chunks.map((c) => ({ doc: c.doc, text: c.text, index_text: c.indexText, loc: c.loc })),
    ).toEqual(goldens.chunk_orders.chunks);
  });

  it('puts pre-first-heading text in an Overview chunk and ignores H4+', () => {
    const chunks = chunkDoc({
      rel: 'x.md',
      fm: { title: 'X', type: 'T', description: 'D' },
      body: 'intro text\n# One\nalpha\n#### deep\nstill alpha\n## Two\nbeta',
    });
    expect(chunks.map((c) => c.loc)).toEqual(['Overview', 'One', 'Two']);
    expect(chunks[0]?.indexText).toBe('[X | T] D > Overview: intro text');
    expect(chunks[1]?.text).toBe('alpha\n#### deep\nstill alpha');
  });

  it('drops empty sections and falls back to rel path as title', () => {
    const chunks = chunkDoc({ rel: 'y.md', fm: {}, body: '# Empty\n\n# Full\ncontent' });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.indexText).toBe('[y.md | ]  > Full: content');
  });

  it('REGRESSION: # comments inside code fences are NOT headings and blocks stay whole', () => {
    const body = [
      '# Deploy',
      'run this:',
      '```bash',
      '# stop the old service',
      'systemctl stop api',
      '# start the new one',
      'systemctl start api-v2',
      '```',
      'done.',
      '# Rollback',
      'reverse it.',
    ].join('\n');
    const chunks = chunkDoc({ rel: 'deploy.md', fm: { title: 'Deploy' }, body });
    expect(chunks.map((c) => c.loc)).toEqual(['Deploy', 'Rollback']);
    expect(chunks[0]?.text).toContain('# stop the old service');
    expect(chunks[0]?.text).toContain('```bash');
    expect(chunks[0]?.text).toContain('```\ndone.');
  });

  it('handles ~~~ fences and headings after a closed fence', () => {
    const chunks = chunkDoc({
      rel: 'x.md',
      fm: {},
      body: '~~~\n# not a heading\n~~~\n# Real\nafter',
    });
    expect(chunks.map((c) => c.loc)).toEqual(['Overview', 'Real']);
  });
});

describe('M13: oversized-section sub-chunking (ADR-019)', () => {
  it('leaves a short section (<= MAX_SECTION_CHARS) as exactly one chunk, unchanged (regression)', () => {
    const chunks = chunkDoc({
      rel: 'short.md',
      fm: { title: 'Short', type: 'Doc', description: 'D' },
      body: '# Heading\nA short paragraph well under the threshold.',
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.loc).toBe('Heading');
    expect(chunks[0]?.text).toBe('A short paragraph well under the threshold.');
    expect(chunks[0]?.indexText).toBe(
      '[Short | Doc] D > Heading: A short paragraph well under the threshold.',
    );
  });

  it('splits a ~6000-char paragraphed section into overlapping sub-chunks, all <= MAX_SECTION_CHARS, same loc, breadcrumbed, with overlap', () => {
    // 30 paragraphs of ~200 chars each, separated by blank lines => ~6000+ chars.
    const paragraph = (n: number): string =>
      `Paragraph ${n}: ${'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua '.repeat(1).trim()} (${n})`;
    const paragraphs = Array.from({ length: 30 }, (_, i) => paragraph(i));
    const body = '# Big\n' + paragraphs.join('\n\n');

    const chunks = chunkDoc({
      rel: 'big.md',
      fm: { title: 'Big', type: 'Doc', description: 'D' },
      body,
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.loc).toBe('Big');
      expect(c.text.length).toBeLessThanOrEqual(MAX_SECTION_CHARS);
      expect(c.indexText.startsWith('[Big | Doc] D > Big: ')).toBe(true);
      expect(c.indexText.endsWith(c.text)).toBe(true);
    }

    // Consecutive sub-chunks should share some overlapping trailing/leading text.
    let sawOverlap = false;
    for (let i = 1; i < chunks.length; i++) {
      const prev = chunks[i - 1]?.text ?? '';
      const cur = chunks[i]?.text ?? '';
      // check if a meaningful trailing slice of prev appears at/near the start of cur
      const tail = prev.slice(-100);
      if (tail.length > 20 && cur.includes(tail.slice(-50))) {
        sawOverlap = true;
      }
    }
    expect(sawOverlap).toBe(true);
  });

  it('hard-splits a giant single-paragraph section with no blank lines (oversized-unit fallback)', () => {
    // ~5000 chars, many \n newlines but never \n\n (single "paragraph" for the splitter).
    const line = 'x'.repeat(80);
    const lines = Array.from({ length: 63 }, () => line); // ~63*81 ~= 5100 chars
    const body = '# Logs\n' + lines.join('\n');

    const chunks = chunkDoc({
      rel: 'giant.md',
      fm: { title: 'Giant', type: 'Doc', description: 'D' },
      body,
    });

    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.loc).toBe('Logs');
      expect(c.text.length).toBeLessThanOrEqual(MAX_SECTION_CHARS);
    }
  });

  it('windowize(): pure helper always terminates and respects MAX_SECTION_CHARS', () => {
    expect(windowize('short text')).toEqual(['short text']);

    const long = ('para one text here. '.repeat(60) + '\n\n' + 'para two text here. '.repeat(60)).trim();
    const windows = windowize(long);
    expect(windows.length).toBeGreaterThan(1);
    for (const w of windows) {
      expect(w.length).toBeLessThanOrEqual(MAX_SECTION_CHARS);
    }

    const noBreaks = 'y'.repeat(9000);
    const hardWindows = windowize(noBreaks);
    expect(hardWindows.length).toBeGreaterThan(1);
    for (const w of hardWindows) {
      expect(w.length).toBeLessThanOrEqual(MAX_SECTION_CHARS);
    }
  });
});
