import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isCandidatesFile, loadGoldens, provenanceSummary } from './schema.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-schema-'));
  mkdirSync(path.join(dir, 'evals'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('loadGoldens (schema v2)', () => {
  it('CRITICAL: skips candidates.yaml — unapproved synthetic never becomes a golden', () => {
    writeFileSync(path.join(dir, 'evals', 'core.yaml'), '- q: real question here\n  cites: [a.md]\n');
    writeFileSync(
      path.join(dir, 'evals', 'candidates.yaml'),
      '- q: UNAPPROVED synthetic\n  cites: [a.md]\n',
    );
    const logs: string[] = [];
    const goldens = loadGoldens(dir, undefined, (m) => logs.push(m));
    expect(goldens).toHaveLength(1);
    expect(goldens[0]?.q).toBe('real question here');
    expect(logs.some((l) => l.includes('candidates.yaml') && l.includes('eval approve'))).toBe(true);
  });

  it('parses v2 fields and keeps v1 files valid', () => {
    writeFileSync(
      path.join(dir, 'evals', 'mixed.yaml'),
      [
        '- q: hand-written question\n  cites: [a.md]',
        '- q: approved synthetic question\n  cites: [b.md]\n  answer: The answer.\n  source: synthetic\n  gen_model: meta/llama-3.3-70b-instruct\n  approved_at: "2026-07-20"',
      ].join('\n'),
    );
    const goldens = loadGoldens(dir);
    expect(goldens[0]?.source).toBeUndefined();
    expect(goldens[1]).toMatchObject({ source: 'synthetic', answer: 'The answer.' });
  });

  it('empty yaml files are tolerated', () => {
    writeFileSync(path.join(dir, 'evals', 'core.yaml'), '- q: only question\n  cites: [a.md]\n');
    writeFileSync(path.join(dir, 'evals', 'empty.yaml'), '\n');
    expect(loadGoldens(dir)).toHaveLength(1);
  });

  it('isCandidatesFile matches both naming forms', () => {
    expect(isCandidatesFile('/x/evals/candidates.yaml')).toBe(true);
    expect(isCandidatesFile('/x/evals/team.candidates.yaml')).toBe(true);
    expect(isCandidatesFile('/x/evals/core.yaml')).toBe(false);
  });
});

describe('provenanceSummary + floor', () => {
  const golden = (i: number, synthetic: boolean) => ({
    q: `q${i}`,
    cites: ['a.md'],
    ...(synthetic ? { source: 'synthetic' as const } : {}),
  });

  it('labels below the 25-question floor', () => {
    const s = provenanceSummary([golden(1, false), golden(2, true)]);
    expect(s.line).toBe('2 questions: 1 hand-written, 1 human-approved synthetic');
    expect(s.meetsFloor).toBe(false);
    expect(s.floorNote).toContain('below the 25-question floor');
  });

  it('meets the floor at 25 human-reviewed questions', () => {
    const s = provenanceSummary(Array.from({ length: 25 }, (_, i) => golden(i, i % 2 === 0)));
    expect(s.meetsFloor).toBe(true);
    expect(s.floorNote).toBeUndefined();
  });
});
