import type { Chunk, Doc } from './types.js';

const HEADING = /^#{1,3} /;
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;

/**
 * Heading-scoped chunker (H1–H3): pre-first-heading text becomes the
 * "Overview" chunk, and each chunk's index text is prefixed with the
 * breadcrumb "[{title} | {type}] {description} > {heading}: ".
 *
 * Fence-aware (ADR-012 divergence from the oracle): `# comment` lines inside
 * ``` / ~~~ code blocks are NOT headings — the oracle's regex split fabricated
 * citations out of shell comments and shredded code blocks across chunks.
 */
export function chunkDoc(doc: Doc): Chunk[] {
  const title = doc.fm['title'] ?? doc.rel;
  const typ = doc.fm['type'] ?? '';
  const desc = doc.fm['description'] ?? '';
  const out: Chunk[] = [];
  let curHead = 'Overview';
  let buf: string[] = [];
  let inFence = false;
  const flush = (): void => {
    if (buf.length === 0) return;
    const text = buf.join('\n').trim();
    if (!text) return;
    out.push({
      doc: doc.rel,
      text,
      indexText: `[${title} | ${typ}] ${desc} > ${curHead}: ${text}`,
      loc: curHead,
    });
  };
  for (const line of doc.body.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      buf.push(line);
    } else if (!inFence && HEADING.test(line)) {
      flush();
      curHead = line.replace(/^[# ]+/, '').trim();
      buf = [];
    } else {
      buf.push(line);
    }
  }
  flush();
  return out;
}

export function chunkDocs(docs: Doc[]): Chunk[] {
  return docs.flatMap(chunkDoc);
}
