import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { corpusHash, loadDocs } from '../core/index.js';
import { DEFAULT_MODEL_ID } from '../core/dense.js';
import { RERANK_MODEL_ID } from '../core/rerank.js';
import { VERSION } from '../version.js';

/**
 * corelore.lock (M10, ADR-011 P1): a minimal, UNSIGNED reproducibility record.
 * `corelore lock <dir>` (explicit command = explicit write) captures the
 * corpus + toolchain fingerprint so eval results are comparable to the locked
 * baseline. No registry, no trust semantics (Phase 3 — DO-NOT-BUILD).
 */

export const LOCK_FILE = 'corelore.lock';

export interface CoreloreLock {
  version: 1;
  created: string;
  corelore_version: string;
  corpus_hash: string;
  doc_count: number;
  models: { embed: string; rerank: string };
  eval_files_hash: string;
}

function evalFilesHash(dir: string): string {
  const evalsDir = path.join(dir, 'evals');
  if (!existsSync(evalsDir)) return 'none';
  const h = createHash('sha256');
  for (const f of readdirSync(evalsDir).sort()) {
    if (f.endsWith('.yaml') || f.endsWith('.yml')) {
      h.update(f).update('\0').update(readFileSync(path.join(evalsDir, f)));
    }
  }
  return h.digest('hex').slice(0, 16);
}

export function computeLock(dir: string): CoreloreLock {
  const docs = loadDocs(dir, () => {});
  return {
    version: 1,
    created: new Date().toISOString().slice(0, 10),
    corelore_version: VERSION,
    corpus_hash: corpusHash(docs, DEFAULT_MODEL_ID).slice(0, 16),
    doc_count: docs.length,
    models: { embed: DEFAULT_MODEL_ID, rerank: RERANK_MODEL_ID },
    eval_files_hash: evalFilesHash(dir),
  };
}

export function runLock(dir: string, log: (m: string) => void = console.log): number {
  const lock = computeLock(dir);
  const fp = path.join(dir, LOCK_FILE);
  writeFileSync(fp, JSON.stringify(lock, null, 2) + '\n');
  log(`corelore: wrote ${fp} (${lock.doc_count} docs, corpus ${lock.corpus_hash}) — commit it for reproducible evals`);
  return 0;
}

export interface LockDrift {
  matches: boolean;
  reasons: string[];
}

export function checkLock(dir: string): LockDrift | null {
  const fp = path.join(dir, LOCK_FILE);
  if (!existsSync(fp)) return null;
  const locked = JSON.parse(readFileSync(fp, 'utf8')) as CoreloreLock;
  const now = computeLock(dir);
  const reasons: string[] = [];
  if (locked.corpus_hash !== now.corpus_hash) {
    reasons.push(`corpus changed (${locked.doc_count}→${now.doc_count} docs, hash ${locked.corpus_hash}→${now.corpus_hash})`);
  }
  if (locked.eval_files_hash !== now.eval_files_hash) reasons.push('eval files changed');
  if (locked.models.embed !== now.models.embed) reasons.push(`embed model ${locked.models.embed}→${now.models.embed}`);
  if (locked.models.rerank !== now.models.rerank) reasons.push(`rerank model ${locked.models.rerank}→${now.models.rerank}`);
  if (locked.corelore_version !== now.corelore_version) {
    reasons.push(`corelore ${locked.corelore_version}→${now.corelore_version}`);
  }
  return { matches: reasons.length === 0, reasons };
}
