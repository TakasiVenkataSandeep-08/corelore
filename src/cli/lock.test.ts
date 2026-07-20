import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLock, computeLock, runLock } from './lock.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-lock-'));
  writeFileSync(path.join(dir, 'a.md'), '# A\nalpha content here');
  mkdirSync(path.join(dir, 'evals'));
  writeFileSync(path.join(dir, 'evals', 'core.yaml'), '- q: q\n  cites: [a.md]\n');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('corelore.lock', () => {
  it('captures corpus + toolchain fingerprint', () => {
    const lock = computeLock(dir);
    expect(lock).toMatchObject({ version: 1, doc_count: 1 });
    expect(lock.corpus_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(lock.models.embed).toBeTruthy();
    expect(lock.models.rerank).toBeTruthy();
  });

  it('runLock writes the file; checkLock matches on an unchanged corpus', () => {
    runLock(dir, () => {});
    expect(existsSync(path.join(dir, 'corelore.lock'))).toBe(true);
    expect(checkLock(dir)?.matches).toBe(true);
  });

  it('reports drift with the changed dimension named', () => {
    runLock(dir, () => {});
    writeFileSync(path.join(dir, 'a.md'), '# A\ncompletely different content now');
    const drift = checkLock(dir);
    expect(drift?.matches).toBe(false);
    expect(drift?.reasons.join(' ')).toMatch(/corpus changed/);
  });

  it('eval-files change is detected independently of corpus', () => {
    runLock(dir, () => {});
    writeFileSync(path.join(dir, 'evals', 'core.yaml'), '- q: q\n  cites: [a.md]\n- q: new\n  cites: [a.md]\n');
    expect(checkLock(dir)?.reasons.join(' ')).toMatch(/eval files changed/);
  });

  it('checkLock returns null when there is no lock file', () => {
    expect(checkLock(dir)).toBeNull();
  });

  it('written lock is valid JSON with the documented shape', () => {
    runLock(dir, () => {});
    const parsed = JSON.parse(readFileSync(path.join(dir, 'corelore.lock'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(
      ['corelore_version', 'corpus_hash', 'created', 'doc_count', 'eval_files_hash', 'models', 'version'].sort(),
    );
  });
});
