import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyQuery } from './classify.js';

interface EvalQuestion {
  q: string;
  cat: 'lookup' | 'multihop' | 'global';
}

const evals = JSON.parse(
  readFileSync(new URL('../../benchmark/evals.json', import.meta.url), 'utf8'),
) as EvalQuestion[];

describe('classifyQuery vs benchmark labels (M5 acceptance: ≥80% = 29/36)', () => {
  it('meets the accuracy floor', () => {
    const hits = evals.filter((e) => classifyQuery(e.q) === e.cat);
    const misses = evals.filter((e) => classifyQuery(e.q) !== e.cat);
    // Log misses so a future regression is diagnosable from the test output.
    for (const m of misses) console.error(`MISS [${m.cat} → ${classifyQuery(m.q)}] ${m.q}`);
    expect(hits.length).toBeGreaterThanOrEqual(29);
  });

  it('classifies each category correctly on canonical examples', () => {
    expect(classifyQuery('What is the freshness SLA on the orders table?')).toBe('lookup');
    expect(classifyQuery('How many days do we have to complete a GDPR erasure request?')).toBe('lookup');
    expect(
      classifyQuery('A freshness alert on orders turns out to be a source-system failure — what severity is it and who is paged?'),
    ).toBe('multihop');
    expect(classifyQuery('List everything currently deprecated or scheduled for removal.')).toBe('global');
    expect(classifyQuery('In how many different ways do refunds affect our revenue metrics?')).toBe('global');
  });
});
