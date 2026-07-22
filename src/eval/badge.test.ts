import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { badgeColor, buildBadge, writeBadge } from './badge.js';
import type { GoldenQuestion } from './schema.js';

const goldens = (n: number): GoldenQuestion[] =>
  Array.from({ length: n }, (_, i) => ({ q: `q${i}`, cites: ['a.md'] }));

describe('badge floor enforcement', () => {
  it('REFUSES below the 25-question human-review floor', () => {
    expect(() => buildBadge({ goldens: goldens(10), passed: 10, total: 10, log: () => {} })).toThrow(
      /below the 25-question floor/,
    );
  });

  it('renders at/above the floor with the right color', () => {
    const badge = buildBadge({ goldens: goldens(25), passed: 25, total: 25, log: () => {} });
    expect(badge).toMatchObject({ schemaVersion: 1, label: 'knowledge', message: '25/25 passing', color: 'brightgreen' });
  });

  it('color scales with pass rate', () => {
    expect(badgeColor(25, 25)).toBe('brightgreen');
    expect(badgeColor(23, 25)).toBe('green');
    expect(badgeColor(20, 25)).toBe('yellow');
    expect(badgeColor(10, 25)).toBe('red');
  });
});

describe('writeBadge', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-badge-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes a valid shields endpoint JSON', () => {
    const file = path.join(dir, 'nested', 'badge.json');
    writeBadge(file, { goldens: goldens(30), passed: 27, total: 30, log: () => {} });
    const written = JSON.parse(readFileSync(file, 'utf8')) as { message: string; color: string };
    expect(written.message).toBe('27/30 passing');
    expect(written.color).toBe('green');
  });
});
