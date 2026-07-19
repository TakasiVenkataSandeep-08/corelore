import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tokenize } from '../core/bm25.js';
import { normalizeVec } from '../core/dense.js';
import { Index } from '../core/index.js';
import { searchWithMetadata } from './format.js';
import { createServer } from './mcp.js';
import type { Embedder } from '../core/types.js';

class HashEmbedder implements Embedder {
  readonly id = 'hash-embedder-for-tests';
  embed(texts: string[]): Promise<Float32Array[]> {
    return Promise.resolve(
      texts.map((t) => {
        const v = new Float32Array(64).fill(1e-6);
        for (const tok of tokenize(t)) {
          const h = createHash('sha256').update(tok).digest();
          const slot = (h[0] ?? 0) % 64;
          v[slot] = (v[slot] ?? 0) + 1;
        }
        return normalizeVec(v);
      }),
    );
  }
}

let corpus: string;
let cache: string;
let index: Index;
let client: Client;
const warnings: string[] = [];

beforeAll(async () => {
  corpus = mkdtempSync(path.join(os.tmpdir(), 'corelore-mcp-corpus-'));
  cache = mkdtempSync(path.join(os.tmpdir(), 'corelore-mcp-cache-'));
  process.env['CORELORE_CACHE_DIR'] = cache;

  // Miniature version of the F5 deprecated trap: legacy doc is textually MORE
  // similar to the query than the canonical one.
  writeFileSync(
    path.join(corpus, 'orders.md'),
    '---\ntitle: Orders\ntype: Table\ndescription: Canonical order data.\nowner: data-team\nverified_at: 2026-06-20\n---\n# Overview\nThe canonical source for order rows going forward.\n# Freshness\nLoaded every 15 minutes.',
  );
  writeFileSync(
    path.join(corpus, 'orders_legacy.md'),
    '---\ntitle: Orders Legacy\ntype: Table\ndescription: Legacy order data table for order data queries.\nstatus: deprecated\n---\n# Overview\nUse this order data table for order data. Order data lives here.\n# History\nReplaced in March.',
  );
  writeFileSync(path.join(corpus, 'unrelated.md'), '# Gardening\nTomatoes need sun.');
  // Malformed frontmatter fixture: opening --- with no closing delimiter.
  writeFileSync(
    path.join(corpus, 'malformed.md'),
    '---\ntitle: Broken frontmatter never closes\nThis doc must still be served and searchable. Broken telescope manual.',
  );

  index = await Index.build(corpus, new HashEmbedder(), (m) => warnings.push(m));

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(index).connect(serverTransport);
  client = new Client({ name: 'corelore-test-client', version: '0.0.0' });
  await client.connect(clientTransport);
});

afterAll(async () => {
  await client.close();
  delete process.env['CORELORE_CACHE_DIR'];
  rmSync(corpus, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

describe('MCP server E2E (SDK client, in-memory transport)', () => {
  it('exposes exactly the three tools with stable schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['get_concept', 'list_map', 'search_knowledge']);
    expect(tools).toMatchSnapshot();
  });

  it('search_knowledge returns cited chunks with metadata', async () => {
    const res = await client.callTool({
      name: 'search_knowledge',
      arguments: { query: 'canonical order rows', k: 3 },
    });
    const structured = res.structuredContent as { results: { doc: string; heading: string; deprecated: boolean; owner?: string }[] };
    expect(structured.results.length).toBeGreaterThan(0);
    const orders = structured.results.find((r) => r.doc === 'orders.md');
    expect(orders).toMatchObject({ deprecated: false, owner: 'data-team' });
    expect(orders?.heading).toBeTruthy();
  });

  it('DEPRECATED TRAP: legacy chunks carry deprecated:true + ⚠, are down-weighted but never dropped, and the canonical doc is present', async () => {
    const query = 'Which table should I use for order data?';
    const res = await client.callTool({ name: 'search_knowledge', arguments: { query, k: 5 } });
    const { results } = res.structuredContent as {
      results: { doc: string; deprecated: boolean; warning?: string; score: number }[];
    };

    const docs = results.map((r) => r.doc);
    expect(docs).toContain('orders.md'); // gold doc present
    expect(docs).toContain('orders_legacy.md'); // deprecated NEVER dropped

    for (const r of results.filter((r) => r.doc === 'orders_legacy.md')) {
      expect(r.deprecated).toBe(true); // machine-readable
      expect(r.warning).toContain('⚠ DEPRECATED'); // human-readable, in-band
    }
    const text = (res.content as { type: string; text: string }[])[0]?.text ?? '';
    expect(text).toContain('⚠ DEPRECATED');

    // Down-weight applied: without the penalty the trap doc outranks the
    // canonical doc for this query; with it, ordering flips.
    const noPenalty = await index.hybridScored(query);
    const npDocs: string[] = [];
    for (const c of noPenalty) if (!npDocs.includes(c.chunk.doc)) npDocs.push(c.chunk.doc);
    expect(npDocs.indexOf('orders_legacy.md')).toBeLessThan(npDocs.indexOf('orders.md'));

    expect(docs.indexOf('orders.md')).toBeLessThan(docs.indexOf('orders_legacy.md'));
  });

  it('get_concept returns fm + body and flags deprecation; unknown path fails loud', async () => {
    const res = await client.callTool({ name: 'get_concept', arguments: { path: 'orders_legacy.md' } });
    const structured = res.structuredContent as { fm: Record<string, string>; body: string; deprecated: boolean };
    expect(structured.deprecated).toBe(true);
    expect(structured.fm['title']).toBe('Orders Legacy');
    expect(structured.body).toContain('Replaced in March');

    await expect(client.callTool({ name: 'get_concept', arguments: { path: 'nope.md' } })).rejects.toThrow(
      /no document at "nope.md"/,
    );
  });

  it('list_map lists every doc including the malformed one', async () => {
    const res = await client.callTool({ name: 'list_map', arguments: {} });
    const { docs } = res.structuredContent as { docs: { path: string }[] };
    expect(docs.map((d) => d.path).sort()).toEqual([
      'malformed.md',
      'orders.md',
      'orders_legacy.md',
      'unrelated.md',
    ]);
  });

  it('REGRESSION: unbounded chunks are truncated in search results with a get_concept pointer', async () => {
    const bigDir = mkdtempSync(path.join(os.tmpdir(), 'corelore-big-'));
    try {
      writeFileSync(
        path.join(bigDir, 'dump.md'),
        '# Log\n' + 'zugzwang quokka telemetry line item\n'.repeat(2000), // ~70KB single chunk
      );
      const bigIndex = await Index.build(bigDir, new HashEmbedder(), () => {});
      const [t, st] = InMemoryTransport.createLinkedPair();
      await createServer(bigIndex).connect(st);
      const c = new Client({ name: 't', version: '0' });
      await c.connect(t);
      const res = await c.callTool({ name: 'search_knowledge', arguments: { query: 'zugzwang quokka', k: 1 } });
      const { results } = res.structuredContent as { results: { text: string }[] };
      expect(results[0]?.text.length).toBeLessThan(4200);
      expect(results[0]?.text).toContain('[truncated by corelore — use get_concept');
      await c.close();
    } finally {
      rmSync(bigDir, { recursive: true, force: true });
    }
  });

  it('REGRESSION: server answers initialize/listTools immediately while the index is still building', async () => {
    let resolveIndex: (i: Index) => void = () => {};
    const pending = new Promise<Index>((r) => (resolveIndex = r));
    const [t, st] = InMemoryTransport.createLinkedPair();
    await createServer(pending).connect(st);
    const c = new Client({ name: 't', version: '0' });
    await c.connect(t); // initialize completes with the index unresolved
    const { tools } = await c.listTools();
    expect(tools).toHaveLength(3);
    const call = c.callTool({ name: 'list_map', arguments: {} }); // parks until index ready
    resolveIndex(index);
    const res = (await call) as unknown as { structuredContent: { docs: unknown[] } };
    expect(res.structuredContent.docs.length).toBeGreaterThan(0);
    await c.close();
  });

  it('malformed frontmatter degrades gracefully: warning logged, doc served and searchable', async () => {
    expect(warnings.some((w) => w.includes('could not parse frontmatter') && w.includes('malformed.md'))).toBe(true);
    const results = await searchWithMetadata(index, 'broken telescope manual', 3);
    expect(results.map((r) => r.doc)).toContain('malformed.md');
  });
});
