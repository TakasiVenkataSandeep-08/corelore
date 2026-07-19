import type { Index } from '../core/index.js';
import type { Chunk, Doc } from '../core/types.js';

/** Rank penalty for deprecated content (PRD §5 hard req 1): down-weighted, NEVER dropped. */
export const DEPRECATION_PENALTY = 0.5;

/** A returned chunk with the metadata every citation must carry. */
export interface CitedChunk {
  doc: string;
  heading: string;
  text: string;
  score: number;
  /** Machine-readable deprecation flag — always present. */
  deprecated: boolean;
  /** Human-readable in-band warning, only when deprecated. */
  warning?: string;
  status?: string;
  owner?: string;
  verified_at?: string;
  /** Best-known content date (verified_at, else timestamp frontmatter). */
  date?: string;
  age_days?: number;
}

export function isDeprecated(doc: Doc): boolean {
  return doc.fm['status'] === 'deprecated';
}

function docDate(doc: Doc): string | undefined {
  return doc.fm['verified_at'] ?? doc.fm['timestamp'];
}

export function toCitedChunk(chunk: Chunk, doc: Doc, score: number, now = new Date()): CitedChunk {
  const deprecated = isDeprecated(doc);
  const cited: CitedChunk = {
    doc: chunk.doc,
    heading: chunk.loc,
    text: chunk.text,
    score,
    deprecated,
  };
  if (deprecated) {
    cited.warning = `⚠ DEPRECATED — do not use for new work; kept for historical reference (${chunk.doc})`;
  }
  const status = doc.fm['status'];
  if (status) cited.status = status;
  const owner = doc.fm['owner'];
  if (owner) cited.owner = owner;
  const verifiedAt = doc.fm['verified_at'];
  if (verifiedAt) cited.verified_at = verifiedAt;
  const date = docDate(doc);
  if (date) {
    cited.date = date;
    const parsed = Date.parse(date);
    if (!Number.isNaN(parsed)) {
      cited.age_days = Math.max(0, Math.floor((now.getTime() - parsed) / 86_400_000));
    }
  }
  return cited;
}

/**
 * Production search for serving: fused candidates → deprecated chunks get
 * score × 0.5 (in-band flagged, never dropped) → stable re-rank → top-k.
 */
export async function searchWithMetadata(
  index: Index,
  query: string,
  k = 5,
  now = new Date(),
  reranker?: { score(query: string, texts: string[]): Promise<number[]> } | null,
): Promise<CitedChunk[]> {
  const candidates = await index.retrieve(query, reranker);
  const penalized = candidates.map((c) => ({
    ...c,
    score: isDeprecated(c.doc) ? c.score * DEPRECATION_PENALTY : c.score,
  }));
  penalized.sort((a, b) => b.score - a.score); // Array.sort is stable — equal scores keep fused order
  return penalized.slice(0, k).map((c) => toCitedChunk(c.chunk, c.doc, c.score, now));
}

/** Human-readable one-chunk citation block (used by MCP text output and `corelore ask`). */
export function formatCitation(c: CitedChunk, rank: number): string {
  const meta: string[] = [];
  if (c.status) meta.push(`status: ${c.status}`);
  if (c.date) meta.push(`date: ${c.date}${c.age_days !== undefined ? ` (${c.age_days}d old)` : ''}`);
  if (c.owner) meta.push(`owner: ${c.owner}`);
  const lines = [`#${rank}  ${c.doc} > ${c.heading}${c.deprecated ? '  ⚠ DEPRECATED' : ''}`];
  if (meta.length > 0) lines.push(`    [${meta.join(' | ')}]`);
  if (c.warning) lines.push(`    ${c.warning}`);
  if (c.text) lines.push(...c.text.split('\n').map((l) => `    ${l}`));
  return lines.join('\n');
}
