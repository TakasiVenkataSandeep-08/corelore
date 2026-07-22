import { statSync } from 'node:fs';
import path from 'node:path';
import { FENCE } from '../core/chunk.js';
import { loadDocs } from '../core/index.js';
import type { Doc } from '../core/types.js';

export type FindingKind = 'stale' | 'broken-link' | 'orphan' | 'deprecated-linked';

export interface StatusFinding {
  kind: FindingKind;
  doc: string;
  detail: string;
}

export interface StatusReport {
  docsChecked: number;
  findings: StatusFinding[];
}

export interface StatusOptions {
  /** Injected clock for deterministic tests. */
  now?: Date;
  /** Age threshold for the mtime/verified_at fallback, in days. */
  staleDays?: number;
}

const MD_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const WIKI_LINK = /\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g;

/** Resolve a markdown link target to a doc rel-path, or null if it's out of scope (external, anchor, non-md). */
function resolveMdTarget(target: string, fromRel: string): string | null {
  const bare = target.split('#')[0]?.split('?')[0] ?? '';
  if (!bare || /^[a-z][a-z0-9+.-]*:/i.test(bare)) return null; // http:, mailto:, etc.
  if (!bare.endsWith('.md')) return null;
  if (bare.startsWith('/')) return path.posix.normalize(bare.slice(1)); // bundle-absolute (OKF §5.1)
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), bare));
}

/**
 * Strip fenced code blocks and inline code spans from a doc body before
 * running the link regexes, so markdown/wikilink syntax shown as an example
 * (inside ``` fences or `inline` spans) is never mistaken for a real link
 * (M12 — false-positive broken links).
 */
function stripCodeForLinks(body: string): string {
  const lines = body.split(/\r?\n/);
  let inFence = false;
  const out = lines.map((line) => {
    if (FENCE.test(line)) {
      inFence = !inFence;
      return '';
    }
    if (inFence) return '';
    return line.replace(/`[^`\n]*`/g, ' ');
  });
  return out.join('\n');
}

export interface LinkGraph {
  /** doc → set of docs it links to (resolved only). */
  outbound: Map<string, Set<string>>;
  /** doc → set of docs linking to it. */
  inbound: Map<string, Set<string>>;
  broken: { doc: string; target: string; kind: 'link' | 'wikilink' }[];
}

export function buildLinkGraph(docs: Doc[]): LinkGraph {
  const byRel = new Set(docs.map((d) => d.rel));
  // Wikilinks resolve case-insensitively against titles and file stems (ARCHITECTURE §Wikilink).
  const wikiTargets = new Map<string, string>();
  for (const d of docs) {
    wikiTargets.set(path.posix.basename(d.rel, '.md').toLowerCase(), d.rel);
    const title = d.fm['title'];
    if (title) wikiTargets.set(title.toLowerCase(), d.rel);
  }

  const graph: LinkGraph = { outbound: new Map(), inbound: new Map(), broken: [] };
  const addEdge = (from: string, to: string): void => {
    if (from === to) return;
    if (!graph.outbound.has(from)) graph.outbound.set(from, new Set());
    graph.outbound.get(from)?.add(to);
    if (!graph.inbound.has(to)) graph.inbound.set(to, new Set());
    graph.inbound.get(to)?.add(from);
  };

  for (const d of docs) {
    const scan = stripCodeForLinks(d.body);
    for (const m of scan.matchAll(MD_LINK)) {
      const target = m[1] ?? '';
      const resolved = resolveMdTarget(target, d.rel);
      if (resolved === null) continue;
      if (byRel.has(resolved)) addEdge(d.rel, resolved);
      else graph.broken.push({ doc: d.rel, target, kind: 'link' });
    }
    for (const m of scan.matchAll(WIKI_LINK)) {
      const name = (m[1] ?? '').trim();
      if (!name) continue;
      const resolved = wikiTargets.get(name.toLowerCase());
      if (resolved) addEdge(d.rel, resolved);
      else graph.broken.push({ doc: d.rel, target: `[[${name}]]`, kind: 'wikilink' });
    }
  }
  return graph;
}

function staleDetail(doc: Doc, absPath: string, now: Date, staleDays: number): string | null {
  const dayMs = 86_400_000;
  const reviewAfter = doc.fm['review_after'];
  if (reviewAfter) {
    const t = Date.parse(reviewAfter);
    if (!Number.isNaN(t)) {
      return t < now.getTime() ? `review_after ${reviewAfter} has passed` : null;
    }
  }
  const verifiedAt = doc.fm['verified_at'];
  if (verifiedAt) {
    const t = Date.parse(verifiedAt);
    if (!Number.isNaN(t)) {
      const age = Math.floor((now.getTime() - t) / dayMs);
      return age > staleDays ? `verified_at ${verifiedAt} is ${age}d old (> ${staleDays}d)` : null;
    }
  }
  const mtime = statSync(absPath).mtimeMs;
  const age = Math.floor((now.getTime() - mtime) / dayMs);
  return age > staleDays ? `no verified_at/review_after; file mtime is ${age}d old (> ${staleDays}d)` : null;
}

export function runStatus(dir: string, opts: StatusOptions = {}): StatusReport {
  const now = opts.now ?? new Date();
  const staleDays = opts.staleDays ?? 180;
  const root = path.resolve(dir);
  const docs = loadDocs(dir);
  const graph = buildLinkGraph(docs);
  const findings: StatusFinding[] = [];

  for (const d of docs) {
    const detail = staleDetail(d, path.join(root, ...d.rel.split('/')), now, staleDays);
    if (detail) findings.push({ kind: 'stale', doc: d.rel, detail });
  }

  for (const b of graph.broken) {
    findings.push({
      kind: 'broken-link',
      doc: b.doc,
      detail: `${b.kind === 'wikilink' ? 'wikilink' : 'link'} to ${b.target} does not resolve`,
    });
  }

  for (const d of docs) {
    const isIndex = path.posix.basename(d.rel) === 'index.md';
    if (!isIndex && (graph.inbound.get(d.rel)?.size ?? 0) === 0) {
      findings.push({ kind: 'orphan', doc: d.rel, detail: 'no inbound links from any other doc' });
    }
  }

  for (const d of docs) {
    if (d.fm['status'] !== 'deprecated') continue;
    const inbound = [...(graph.inbound.get(d.rel) ?? [])];
    if (inbound.length > 0) {
      findings.push({
        kind: 'deprecated-linked',
        doc: d.rel,
        detail: `deprecated but still linked from ${inbound.sort().join(', ')}`,
      });
    }
  }

  return { docsChecked: docs.length, findings };
}

export function formatReport(report: StatusReport): string {
  const lines: string[] = [];
  const kinds: [FindingKind, string][] = [
    ['stale', 'Stale'],
    ['broken-link', 'Broken links'],
    ['orphan', 'Orphans'],
    ['deprecated-linked', 'Deprecated but still linked'],
  ];
  lines.push(`corelore status: ${report.docsChecked} docs checked, ${report.findings.length} finding(s)`);
  for (const [kind, label] of kinds) {
    const rows = report.findings.filter((f) => f.kind === kind);
    if (rows.length === 0) continue;
    lines.push(`\n${label} (${rows.length}):`);
    for (const f of rows) lines.push(`  ${f.doc} — ${f.detail}`);
  }
  if (report.findings.length === 0) lines.push('All clean ✔');
  return lines.join('\n');
}
