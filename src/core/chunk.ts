import type { Chunk, Doc } from './types.js';

const HEADING = /^#{1,3} /;
export const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;

/**
 * Sections longer than this (ADR-019) get split into overlapping sub-chunks
 * instead of becoming one giant chunk — diluted embeddings + a 4KB MCP
 * truncation blind spot (see `MAX_CHUNK_CHARS` in serve/mcp.ts). Set strictly
 * above the largest benchmark/corpus section (401 chars measured) so parity
 * holds by construction: every benchmark section stays a single chunk.
 */
export const MAX_SECTION_CHARS = 2000;
const OVERLAP_CHARS = 200;

/**
 * Splits `text` into windows of at most `MAX_SECTION_CHARS`, preferring
 * paragraph boundaries (split on blank lines) and carrying ~OVERLAP_CHARS of
 * trailing context from the previous window into the next one. Falls back to
 * a hard character split for any single unit (paragraph, or a whole
 * no-blank-line section) that itself exceeds the threshold — this guarantees
 * the function always terminates and every returned window's length is
 * <= MAX_SECTION_CHARS.
 */
export function windowize(text: string): string[] {
  if (text.length <= MAX_SECTION_CHARS) return [text];

  // Hard character-split fallback for a unit too big to fit in one window on
  // its own (e.g. one giant paragraph, or a whole section with no blank
  // lines).
  const hardSplit = (unit: string): string[] => {
    const windows: string[] = [];
    let start = 0;
    while (start < unit.length) {
      const end = Math.min(start + MAX_SECTION_CHARS, unit.length);
      windows.push(unit.slice(start, end));
      if (end >= unit.length) break;
      start = end - OVERLAP_CHARS;
      if (start < 0) start = 0;
    }
    return windows;
  };

  const paragraphs = text.split(/\n\n+/);
  const windows: string[] = [];
  let cur = '';

  const pushCur = (): void => {
    if (cur) windows.push(cur);
    cur = '';
  };

  for (const para of paragraphs) {
    const candidate = cur ? `${cur}\n\n${para}` : para;
    if (candidate.length <= MAX_SECTION_CHARS) {
      cur = candidate;
      continue;
    }
    // Adding this paragraph would overflow the current window.
    if (cur) {
      pushCur();
      // carry ~OVERLAP_CHARS of trailing context into the next window
      const prevWindow = windows[windows.length - 1] ?? '';
      const overlap = prevWindow.slice(-OVERLAP_CHARS);
      cur = overlap ? `${overlap}\n\n${para}` : para;
    } else {
      cur = para;
    }
    // The paragraph itself (possibly with carried overlap) may still be too
    // big on its own — hard-split it and keep any remainder as `cur`.
    if (cur.length > MAX_SECTION_CHARS) {
      const hard = hardSplit(cur);
      for (const w of hard.slice(0, -1)) windows.push(w);
      cur = hard[hard.length - 1] ?? '';
    }
  }
  pushCur();

  return windows.length > 0 ? windows : [text];
}

/**
 * Heading-scoped chunker (H1–H3): pre-first-heading text becomes the
 * "Overview" chunk, and each chunk's index text is prefixed with the
 * breadcrumb "[{title} | {type}] {description} > {heading}: ".
 *
 * Fence-aware (ADR-012 divergence from the oracle): `# comment` lines inside
 * ``` / ~~~ code blocks are NOT headings — the oracle's regex split fabricated
 * citations out of shell comments and shredded code blocks across chunks.
 *
 * Oversized sections (> MAX_SECTION_CHARS) are split into overlapping
 * sub-chunks (ADR-019) — each keeps the same `loc`/breadcrumb, only `text`
 * (and therefore `indexText`) differs per window.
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
    if (text.length <= MAX_SECTION_CHARS) {
      out.push({
        doc: doc.rel,
        text,
        indexText: `[${title} | ${typ}] ${desc} > ${curHead}: ${text}`,
        loc: curHead,
      });
      return;
    }
    for (const subText of windowize(text)) {
      out.push({
        doc: doc.rel,
        text: subText,
        indexText: `[${title} | ${typ}] ${desc} > ${curHead}: ${subText}`,
        loc: curHead,
      });
    }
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
