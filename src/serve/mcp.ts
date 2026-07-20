import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { VERSION } from '../version.js';
import type { Index } from '../core/index.js';
import { formatCitation, searchWithMetadata, toCitedChunk, isDeprecated } from './format.js';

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

/** `index` may be a promise: the server answers `initialize` immediately while
 * the (possibly model-downloading) index build finishes behind the tools —
 * otherwise cold starts blow the MCP client's startup timeout. */
export function createServer(index: Index | Promise<Index>, deps: ServeDeps = {}): Server {
  const server = new Server(
    { name: 'corelore', version: VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const idx = await index;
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

export async function serveStdio(index: Index | Promise<Index>, deps: ServeDeps = {}): Promise<void> {
  const server = createServer(index, deps);
  await server.connect(new StdioServerTransport()); // respond to initialize immediately
  const idx = await index;
  console.error(`corelore: serving ${idx.docs.length} docs over MCP (stdio)`);
}
