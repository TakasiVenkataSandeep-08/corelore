import fs from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { VERSION } from '../version.js';
import type { Index } from '../core/index.js';
import { formatCitation, searchWithMetadata, toCitedChunk, isDeprecated } from './format.js';
import { makeReindexer } from './reindex.js';

// Low-level Server API with plain JSON schemas on purpose: keeps zod out of our
// direct dependencies (ARCHITECTURE §Stack approves only @modelcontextprotocol/sdk).
const TOOLS = [
  {
    name: 'search_knowledge',
    description:
      'Search the knowledge folder. Returns the top-k chunks with citations (doc, heading) and metadata (status, date/age, owner). Deprecated content is flagged in-band with a machine-readable `deprecated: true` and rank-penalized, never hidden.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The question or search phrase' },
        k: { type: 'number', description: 'Number of chunks to return (default 5)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_concept',
    description:
      'Fetch one document in full by its path relative to the served root (e.g. "tables/orders.md"). Returns frontmatter metadata and the raw body.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Doc path relative to the served root' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_map',
    description:
      'List every document in the served folder with title, type, description and status — a table of contents for the knowledge base.',
    inputSchema: { type: 'object', properties: {} },
  },
] as const;

export interface ServeDeps {
  reranker?: { score(query: string, texts: string[]): Promise<number[]> } | null;
  /** Instrumentation hook (M5): gets the query ONLY for local type-classification;
   * emitted telemetry events carry counts/flags, never text. */
  onQuery?: (info: { latencyMs: number; k: number; deprecatedFlagShown: boolean; query: string }) => void;
}

/** Cap per-chunk text in MCP responses; unbounded chunks (headingless dumps)
 * otherwise blow agent context windows — a 5MB doc produced a 9.9MB response. */
const MAX_CHUNK_CHARS = 4000;
const truncated = (text: string): string =>
  text.length > MAX_CHUNK_CHARS
    ? `${text.slice(0, MAX_CHUNK_CHARS)}\n… [truncated by corelore — use get_concept for the full document]`
    : text;

/** Returned by createServer: the MCP Server plus a `setIndex` escape hatch
 * (M14) so a long-running `serve --watch` can swap in a freshly rebuilt
 * index without tearing down the connection. */
export interface CoreloreServer extends Server {
  /** Swap the index the CallTool handler reads on its NEXT call. Safe to call
   * at any time, including while the current index is still a pending promise. */
  setIndex(next: Index | Promise<Index>): void;
}

/** `index` may be a promise: the server answers `initialize` immediately while
 * the (possibly model-downloading) index build finishes behind the tools —
 * otherwise cold starts blow the MCP client's startup timeout. */
export function createServer(index: Index | Promise<Index>, deps: ServeDeps = {}): CoreloreServer {
  const server = new Server(
    { name: 'corelore', version: VERSION },
    { capabilities: { tools: {} } },
  ) as CoreloreServer;

  // Mutable holder: handlers read `holder.current` on every call instead of
  // closing over a fixed `index`, so `setIndex` below actually takes effect.
  const holder: { current: Index | Promise<Index> } = { current: index };
  server.setIndex = (next: Index | Promise<Index>): void => {
    holder.current = next;
  };

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const idx = await holder.current;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    switch (req.params.name) {
      case 'search_knowledge': {
        const query = typeof args['query'] === 'string' ? args['query'] : '';
        if (!query) throw new Error('corelore: search_knowledge requires a non-empty `query`');
        const k = typeof args['k'] === 'number' && args['k'] > 0 ? Math.floor(args['k']) : 5;
        const t0 = Date.now();
        const raw = await searchWithMetadata(idx, query, k, new Date(), deps.reranker);
        const results = raw.map((c) => ({ ...c, text: truncated(c.text) }));
        deps.onQuery?.({
          latencyMs: Date.now() - t0,
          k,
          deprecatedFlagShown: results.some((r) => r.deprecated),
          query,
        });
        const text = results.map((c, i) => formatCitation(c, i + 1)).join('\n\n');
        return {
          content: [{ type: 'text', text }],
          structuredContent: { results },
        };
      }
      case 'get_concept': {
        const path = typeof args['path'] === 'string' ? args['path'] : '';
        const doc = idx.byRel.get(path);
        if (!doc) {
          throw new Error(
            `corelore: no document at "${path}" — paths are relative to the served root, e.g. "tables/orders.md" (try list_map)`,
          );
        }
        const cited = toCitedChunk(
          { doc: doc.rel, text: doc.body, indexText: '', loc: 'FULL DOCUMENT' },
          doc,
          1,
        );
        const header = formatCitation({ ...cited, text: '' }, 1);
        return {
          content: [{ type: 'text', text: `${header}\n${doc.body}` }],
          structuredContent: { path: doc.rel, fm: doc.fm, deprecated: isDeprecated(doc), body: doc.body },
        };
      }
      case 'list_map': {
        const docs = idx.docs.map((d) => ({
          path: d.rel,
          title: d.fm['title'] ?? d.rel,
          type: d.fm['type'] ?? '',
          description: d.fm['description'] ?? '',
          status: d.fm['status'] ?? 'active',
          deprecated: isDeprecated(d),
        }));
        const text = docs
          .map((d) => `${d.path} — ${d.title}${d.deprecated ? ' ⚠ DEPRECATED' : ''}${d.description ? `: ${d.description}` : ''}`)
          .join('\n');
        return { content: [{ type: 'text', text }], structuredContent: { docs } };
      }
      default:
        throw new Error(`corelore: unknown tool "${req.params.name}"`);
    }
  });

  return server;
}

export interface ServeStdioOptions extends ServeDeps {
  /** Opt-in (M14, ADR-020): watch `watchDir` for changes and re-index the
   * live server in place. Default (unset/false): unchanged one-shot behavior. */
  watch?: boolean;
  /** Folder to watch — required alongside `watch: true`. */
  watchDir?: string;
  /** Rebuild function used by the watcher, e.g. `() => Index.build(dir, embedder)`.
   * Required alongside `watch: true`. */
  rebuild?: () => Promise<Index>;
}

export async function serveStdio(
  index: Index | Promise<Index>,
  deps: ServeStdioOptions = {},
): Promise<void> {
  const server = createServer(index, deps);
  await server.connect(new StdioServerTransport()); // respond to initialize immediately
  const idx = await index;
  console.error(`corelore: serving ${idx.docs.length} docs over MCP (stdio)`);

  if (deps.watch && deps.watchDir && deps.rebuild) {
    const reindexer = makeReindexer({
      build: deps.rebuild,
      onIndex: (next) => server.setIndex(next),
      log: (m) => console.error(m),
    });
    // fs.watch's error modes are platform-dependent (unsupported, permission
    // denied, too many watches, or the directory disappearing mid-watch) and
    // can surface either as a synchronous throw or an async 'error' event —
    // a watcher failure must never take the server down, so both are caught
    // and just fall back to serving the last good index without live reload.
    try {
      const watcher = fs.watch(deps.watchDir, { recursive: true }, () => reindexer.onChange());
      watcher.on('error', (err) => {
        console.error(
          `corelore: file watcher stopped (${err instanceof Error ? err.message : String(err)}) — continuing without --watch`,
        );
        watcher.close();
      });
      console.error(`corelore: watching ${deps.watchDir} for changes (--watch)`);
    } catch (err) {
      console.error(
        `corelore: could not watch ${deps.watchDir} for changes (${err instanceof Error ? err.message : String(err)}) — continuing without --watch`,
      );
    }
  }
}
