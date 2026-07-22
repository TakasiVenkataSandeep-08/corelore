import { extractJson } from '../llm.js';
import type { CompleteFn } from '../llm.js';
import type { AnswerResult } from './answer.js';
import type { CitedChunk } from '../../serve/format.js';
import { formatChunksForLlm } from './answer.js';

/** Bump deliberately when editing the prompt — invalidates the judge cache. */
export const JUDGE_PROMPT_VERSION = 'judge-1';

// Blinded: the judge is never told what produced the answer. Claims-audit
// comes BEFORE the verdict (justify-then-score); verbosity bias is inverted —
// every extra sentence is another chance to be unsupported.
export const JUDGE_SYSTEM_PROMPT = `You grade a generated answer against a reference answer and the context chunks the generator was given. Output STRICT JSON only:
{"claims": [{"claim": "...", "supported_by": "doc/path.md" | null}], "unsupported_claims": ["..."], "correct": "yes"|"partial"|"no", "grounded": true|false}
Rules:
1. Grade substance only. Length, style, and phrasing are irrelevant; extra detail earns nothing.
2. FIRST list every factual claim in the generated answer, and for each, the chunk path that supports it (or null if none does).
3. "grounded" is true only if EVERY claim is supported by a provided chunk. Any unsupported claim makes the answer ungrounded.
4. "correct" compares the generated answer's substance to the reference answer: "yes" = same facts, "partial" = some but not all key facts, "no" = contradicts or misses the point.
5. You are not told what produced the answer. Judge only what is written.
Respond with the JSON object and nothing else.`;

export interface Verdict {
  claims: { claim: string; supported_by: string | null }[];
  unsupported_claims: string[];
  correct: 'yes' | 'partial' | 'no';
  grounded: boolean;
}

export function validateVerdict(raw: unknown): Verdict | string[] {
  const e = raw as Partial<Verdict>;
  const errors: string[] = [];
  if (!Array.isArray(e.claims)) errors.push('claims must be an array');
  if (!Array.isArray(e.unsupported_claims)) errors.push('unsupported_claims must be an array');
  if (e.correct !== 'yes' && e.correct !== 'partial' && e.correct !== 'no') {
    errors.push('correct must be yes|partial|no');
  }
  if (typeof e.grounded !== 'boolean') errors.push('grounded must be boolean');
  if (errors.length > 0) return errors;
  return {
    claims: (e.claims as Verdict['claims']).map((c) => ({
      claim: String(c?.claim ?? ''),
      supported_by: typeof c?.supported_by === 'string' ? c.supported_by : null,
    })),
    unsupported_claims: (e.unsupported_claims as unknown[]).map(String),
    correct: e.correct as Verdict['correct'],
    grounded: e.grounded as boolean,
  };
}

export async function judgeAnswer(
  q: string,
  generated: AnswerResult,
  expected: string,
  chunks: CitedChunk[],
  complete: CompleteFn,
): Promise<Verdict> {
  const base = [
    `Question: ${q}`,
    `Reference answer (human-approved): ${expected}`,
    `Generated answer to grade: ${generated.answer}`,
    `Generated answer's cited paths: ${generated.citations.join(', ') || '(none)'}`,
    `Context chunks the generator was given:\n\n${formatChunksForLlm(chunks)}`,
  ].join('\n\n');
  let prompt = base;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await complete(prompt, { system: JUDGE_SYSTEM_PROMPT, maxTokens: 1500 });
    let parsed: unknown;
    try {
      parsed = extractJson(res.text);
    } catch {
      prompt = `${base}\n\nYour previous response was not valid JSON. Respond with ONLY the JSON object.`;
      continue;
    }
    const validated = validateVerdict(parsed);
    if (!Array.isArray(validated)) return validated;
    if (attempt === 2) throw new Error(`judge output invalid after retry: ${validated.join('; ')}`);
    prompt = `${base}\n\nYour previous response had these problems — fix them and respond with corrected JSON only:\n${validated.join('\n')}`;
  }
  throw new Error('judge produced no valid output');
}
