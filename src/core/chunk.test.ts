import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chunkDoc } from './chunk.js';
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
