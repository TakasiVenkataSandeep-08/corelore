import type { Frontmatter } from './types.js';

export interface Parsed {
  fm: Frontmatter;
  body: string;
}

const OPEN = /^---[ \t]*\r?\n/;
const CLOSE = /^---[ \t]*(?:\r?\n|$)/m;

/**
 * Frontmatter parser: an opening `---` line closed by a `---` LINE (both
 * delimiters line-anchored, like gray-matter/Obsidian). `key: value` lines
 * only; tolerant of everything — never throws on user docs.
 *
 * Deliberate divergence from the Python oracle's naive substring split
 * (ADR-012): the oracle truncates parsing at a `---` inside a value, which
 * can silently drop a later `status: deprecated` — the exact failure this
 * product exists to prevent.
 */
export function parseMarkdown(raw: string): Parsed {
  const fm: Frontmatter = {};
  let body = raw;
  const open = OPEN.exec(raw);
  if (open) {
    const rest = raw.slice(open[0].length);
    const close = CLOSE.exec(rest);
    if (close) {
      for (const line of rest.slice(0, close.index).trim().split(/\r\n|\r|\n/)) {
        const i = line.indexOf(':');
        if (i !== -1) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      body = rest.slice(close.index + close[0].length);
    }
  }
  return { fm, body: body.trim() };
}

/** True when a doc opens a frontmatter block that never closes (used for the loud warning). */
export function hasUnclosedFrontmatter(raw: string): boolean {
  const open = OPEN.exec(raw);
  return open !== null && !CLOSE.test(raw.slice(open[0].length));
}
