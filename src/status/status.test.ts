import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { formatReport, runStatus } from './status.js';

const FIXTURE = fileURLToPath(new URL('../../test/fixtures/status-corpus', import.meta.url));
const NOW = new Date('2026-07-19T00:00:00Z');

describe('corelore status on the seeded fixture corpus', () => {
  const report = runStatus(FIXTURE, { now: NOW });
  const byKind = (k: string): string[] =>
    report.findings.filter((f) => f.kind === k).map((f) => f.doc).sort();

  it('detects exactly 2 stale, 1 broken link, 1 orphan, 1 deprecated-but-linked — zero false positives', () => {
    expect(byKind('stale')).toEqual(['guides/stale-review.md', 'guides/stale-verified.md']);
    expect(byKind('broken-link')).toEqual(['guides/broken.md']);
    expect(byKind('orphan')).toEqual(['guides/orphan.md']);
    expect(byKind('deprecated-linked')).toEqual(['guides/old-pipeline.md']);
    expect(report.findings).toHaveLength(5);
    expect(report.docsChecked).toBe(7);
  });

  it('explains each finding', () => {
    const details = Object.fromEntries(report.findings.map((f) => [`${f.kind}:${f.doc}`, f.detail]));
    expect(details['stale:guides/stale-review.md']).toContain('review_after 2026-06-01');
    expect(details['stale:guides/stale-verified.md']).toContain('verified_at 2025-01-01');
    expect(details['broken-link:guides/broken.md']).toContain('/guides/missing.md');
    expect(details['deprecated-linked:guides/old-pipeline.md']).toContain('index.md');
  });

  it('formatReport groups findings and stays parseable by humans', () => {
    const text = formatReport(report);
    expect(text).toContain('7 docs checked, 5 finding(s)');
    expect(text).toContain('Stale (2):');
    expect(text).toContain('Broken links (1):');
    expect(text).toContain('Orphans (1):');
    expect(text).toContain('Deprecated but still linked (1):');
  });
});

describe('mtime fallback', () => {
  it('flags docs with no date frontmatter whose file mtime exceeds the threshold', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-status-'));
    try {
      const old = path.join(dir, 'old.md');
      const fresh = path.join(dir, 'fresh.md');
      writeFileSync(old, '# Old\nNo dates here. See [fresh](/fresh.md).');
      writeFileSync(fresh, '# Fresh\nAlso dateless. See [old](/old.md).');
      const past = new Date('2025-01-01T00:00:00Z');
      utimesSync(old, past, past);
      const report = runStatus(dir, { now: new Date('2026-07-19T00:00:00Z') });
      const stale = report.findings.filter((f) => f.kind === 'stale');
      expect(stale.map((f) => f.doc)).toEqual(['old.md']);
      expect(stale[0]?.detail).toContain('file mtime');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('links inside code blocks and inline code spans are ignored (M12)', () => {
  it('reports the real broken link outside code but zero false positives from fenced/inline markdown', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-code-links-'));
    try {
      writeFileSync(
        path.join(dir, 'doc.md'),
        [
          '# Doc',
          'Real broken link outside code: [broken](/missing.md)',
          '',
          '```',
          '[[ghost-wiki]]',
          '[fake](does-not-exist.md)',
          '```',
          '',
          'Inline example: `[inline](nope.md)` should not be checked.',
          '',
        ].join('\n'),
      );
      const report = runStatus(dir, { now: NOW });
      const broken = report.findings.filter((f) => f.kind === 'broken-link');
      expect(broken).toHaveLength(1);
      expect(broken[0]?.doc).toBe('doc.md');
      expect(broken[0]?.detail).toContain('/missing.md');
      const allDetails = broken.map((f) => f.detail).join('\n');
      expect(allDetails).not.toContain('ghost-wiki');
      expect(allDetails).not.toContain('does-not-exist.md');
      expect(allDetails).not.toContain('nope.md');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('wikilink resolution', () => {
  it('resolves case-insensitively by title and stem; unresolved wikilinks are broken', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-wiki-'));
    try {
      writeFileSync(
        path.join(dir, 'index.md'),
        '# Map\n[[my note]] and [[Deep Dive]] resolve; [[Ghost Page]] does not.',
      );
      writeFileSync(path.join(dir, 'My Note.md'), '# n\ncontent');
      writeFileSync(path.join(dir, 'other.md'), '---\ntitle: Deep Dive\n---\nSee [[My Note]].');
      const report = runStatus(dir, { now: NOW });
      const broken = report.findings.filter((f) => f.kind === 'broken-link');
      expect(broken).toHaveLength(1);
      expect(broken[0]?.detail).toContain('[[Ghost Page]]');
      expect(report.findings.filter((f) => f.kind === 'orphan')).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
