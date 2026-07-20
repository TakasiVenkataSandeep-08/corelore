export type QueryType = 'lookup' | 'multihop' | 'global';

// Heuristic v1 per TELEMETRY.md — upgrade only with real logged data.
// Purpose: measures multihop share of traffic, which GATES the Phase-2 graph.

const GLOBAL_TEMPLATES = [
  /^\s*(list|enumerate)\b/i, // "List everything ..."
  /\bsummari[sz]e\b/i, // "Summarize our full ..."
  /\bhow many\b[^?]*\bways\b/i, // "In how many different ways ..."
  /\b(all|every)\b[^?]*\b(deprecated|across|overall)\b/i,
];

const INTERROGATIVE = /\b(what|which|who|whom|whose|where|when|why|how)\b/i;
const CLAUSE_JOINER = /\b(?:and|then)\b/i;

/**
 * lookup | multihop | global. Multihop = at least two clauses, joined by
 * and/then, that each ask their own question ("what severity is it and who
 * is paged") — the "two concepts cascaded" template from the spec.
 */
export function classifyQuery(q: string): QueryType {
  if (GLOBAL_TEMPLATES.some((t) => t.test(q))) return 'global';
  const askingClauses = q.split(CLAUSE_JOINER).filter((seg) => INTERROGATIVE.test(seg));
  if (askingClauses.length >= 2) return 'multihop';
  return 'lookup';
}
