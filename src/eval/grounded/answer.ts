import { formatCitation } from '../../serve/format.js';
import type { CitedChunk } from '../../serve/format.js';
import { extractJson } from '../llm.js';
import type { CompleteFn } from '../llm.js';

/** Bump deliberately when editing the prompt — invalidates the answer cache. */
export const ANS_PROMPT_VERSION = 'ans-1';

export const ANS_SYSTEM_PROMPT = `You answer a question using ONLY the provided context chunks. Output STRICT JSON only: {"answerable": true|false, "answer": "...", "citations": ["doc/path.md", ...]}. Rules:
1. Use ONLY facts present in the context chunks — no outside knowledge whatsoever.
2. Cite the doc path for every claim; "citations" lists each chunk path you relied on, copied character-for-character.
3. If the context does not contain the answer, set "answerable": false and say so in "answer" — do not guess.
4. Keep the answer to 1-3 factual sentences.
Respond with the JSON object and nothing else.`;

export interface AnswerResult {
  answerable: boolean;
  answer: string;
  citations: string[];
}

export function formatChunksForLlm(chunks: CitedChunk[]): string {
  return chunks.map((c, i) => formatCitation(c, i + 1)).join('\n\n');
}

/** Models often echo the display form "doc.md > Heading" — normalize to the bare path. */
export function normalizeCitation(c: string): string {
  return c.split(' > ')[0]?.trim() ?? c;
}

export function validateAnswer(raw: unknown, allowedDocs: Set<string>): AnswerResult | string[] {
  const e = raw as Partial<AnswerResult>;
  const errors: string[] = [];
  if (typeof e.answerable !== 'boolean') errors.push('answerable must be boolean');
  if (typeof e.answer !== 'string' || e.answer.trim().length === 0) errors.push('answer missing');
  let citations: string[] = [];
  if (!Array.isArray(e.citations)) {
    errors.push('citations must be an array');
  } else {
    citations = e.citations.map((c) => normalizeCitation(String(c)));
    for (const c of citations) {
      if (!allowedDocs.has(c)) {
        errors.push(`citation ${JSON.stringify(c)} is not one of the provided chunk paths`);
      }
    }
  }
  if (errors.length > 0) return errors;
  return { answerable: e.answerable as boolean, answer: e.answer as string, citations };
}

export async function answerFromChunks(
  q: string,
  chunks: CitedChunk[],
  complete: CompleteFn,
): Promise<AnswerResult> {
  const allowed = new Set(chunks.map((c) => c.doc));
  const base = `Allowed citation paths (copy exactly, no headings): ${[...allowed].join(', ')}\n\nContext chunks:\n\n${formatChunksForLlm(chunks)}\n\nQuestion: ${q}`;
  let prompt = base;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await complete(prompt, { system: ANS_SYSTEM_PROMPT, maxTokens: 1000 });
    let parsed: unknown;
    try {
      parsed = extractJson(res.text);
    } catch {
      prompt = `${base}\n\nYour previous response was not valid JSON. Respond with ONLY the JSON object.`;
      continue;
    }
    const validated = validateAnswer(parsed, allowed);
    if (!Array.isArray(validated)) return validated;
    if (attempt === 2) throw new Error(`answerer output invalid after retry: ${validated.join('; ')}`);
    prompt = `${base}\n\nYour previous response had these problems — fix them and respond with corrected JSON only:\n${validated.join('\n')}`;
  }
  throw new Error('answerer produced no valid output');
}
