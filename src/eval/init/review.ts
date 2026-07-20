import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import type { Candidate } from './generate.js';
import type { GoldenQuestion } from '../schema.js';

/**
 * Human-approval loop (M7). The ONLY path from synthetic candidate to live
 * eval is one keypress per question (or hand-editing YAML, which is by
 * definition human review). Deliberately no --approve-all: this is the
 * enforcement of the mandatory-human-approval counter-metric.
 */

export interface ReviewOptions {
  candidates?: string;
}

export interface ReviewDeps {
  ask?: (prompt: string) => Promise<string>;
  log?: (m: string) => void;
}

export function readCandidates(file: string): Candidate[] {
  if (!existsSync(file)) {
    throw new Error(
      `corelore: no candidates file at ${file} — generate one with \`corelore eval init\``,
    );
  }
  const parsed: unknown = parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`corelore: ${file} is not a candidates list`);
  return parsed as Candidate[];
}

function appendApproved(file: string, entry: GoldenQuestion): void {
  const existing: GoldenQuestion[] = existsSync(file)
    ? ((parse(readFileSync(file, 'utf8')) as GoldenQuestion[] | null) ?? [])
    : [];
  existing.push(entry);
  writeFileSync(file, stringify(existing));
}

export async function reviewCandidates(
  dir: string,
  opts: ReviewOptions = {},
  deps: ReviewDeps = {},
): Promise<number> {
  const log = deps.log ?? console.log;
  const candidatesPath = opts.candidates ?? path.join(dir, 'evals', 'candidates.yaml');
  const approvedPath = path.join(dir, 'evals', 'synthetic.yaml');
  const candidates = readCandidates(candidatesPath);
  if (candidates.length === 0) {
    log('corelore: no pending candidates — all reviewed.');
    return 0;
  }

  const ask =
    deps.ask ??
    (await (async () => {
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      return (q: string) => rl.question(q);
    })());

  const total = candidates.length;
  let approved = 0;
  let index = 0;
  while (index < candidates.length) {
    const c = candidates[index];
    if (!c) break;
    log(
      `\n[${index + 1}/${total}] ${c.type} · retrieval: ${c.retrieval_check === 'pass' ? '✓ pass' : '✗ FAIL'} · quote ${c.quote_verified ? 'verified' : 'NOT VERIFIED'}\n` +
        `  Q: ${c.q}\n` +
        `  cites: ${c.cites.join(', ')}\n` +
        `  answer: ${c.answer}\n` +
        `  quote: "${c.quote}"`,
    );
    const choice = (await ask('  [a]pprove  [e]dit question  [c]hange cites  [s]kip  [q]uit (progress saved): '))
      .trim()
      .toLowerCase();
    if (choice === 'a') {
      appendApproved(approvedPath, {
        q: c.q,
        cites: c.cites,
        answer: c.answer,
        source: 'synthetic',
        gen_model: c.gen_model,
        approved_at: new Date().toISOString().slice(0, 10),
        ...(c.edited ? { edited: true } : {}),
      } as GoldenQuestion & { edited?: boolean });
      candidates.splice(index, 1);
      approved++;
    } else if (choice === 'e') {
      const newQ = (await ask('  new question text: ')).trim();
      if (newQ) {
        c.q = newQ;
        (c as Candidate & { edited?: boolean }).edited = true;
      }
    } else if (choice === 'c') {
      const newCites = (await ask('  cites (comma-separated doc paths): '))
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (newCites.length > 0) {
        c.cites = newCites;
        (c as Candidate & { edited?: boolean }).edited = true;
      }
    } else if (choice === 's') {
      index++;
    } else if (choice === 'q') {
      break;
    }
    // any other key: re-show the same candidate
  }

  writeFileSync(candidatesPath, stringify(candidates));
  log(
    `\ncorelore: ${approved} approved → ${approvedPath} · ${candidates.length} still pending in ${candidatesPath}`,
  );
  return 0;
}
