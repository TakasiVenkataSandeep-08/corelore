import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Telemetry, validateEvent } from './telemetry.js';
import type { TelemetryEvent } from './telemetry.js';

let dir: string;
let telemetry: Telemetry;

const readEvents = (): TelemetryEvent[] => {
  const p = path.join(dir, 'telemetry.jsonl');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TelemetryEvent);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'corelore-telemetry-'));
  telemetry = new Telemetry(dir);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('default OFF (ADR-005, binding)', () => {
  it('emits nothing until opted in', () => {
    telemetry.emit('query', { type: 'lookup', latency_ms: 5, k: 5, deprecated_flag_shown: false, rerank: true }, '/tmp/x');
    telemetry.emit('index_built', { docs: 1, tokens_est: 10, ms: 1, cache_hit: false }, '/tmp/x');
    expect(readEvents()).toHaveLength(0);
    expect(telemetry.isEnabled()).toBe(false);
  });

  it('statusLine reports OFF and the uploader is hard-disabled', () => {
    expect(telemetry.statusLine()).toContain('OFF (default)');
    expect(telemetry.maybeUpload()).toContain('DISABLED (no endpoint exists yet)');
  });
});

describe('consent hint on serve', () => {
  it('prints once, then never nags again', () => {
    const first = telemetry.serveConsentHint();
    expect(first).toContain('telemetry is OFF');
    expect(first).toContain('never your content');
    expect(telemetry.serveConsentHint()).toBeNull();
    expect(new Telemetry(dir).serveConsentHint()).toBeNull(); // persisted
  });

  it('never shows when already enabled', () => {
    telemetry.enable();
    expect(telemetry.serveConsentHint()).toBeNull();
  });
});

describe('opt-in lifecycle', () => {
  it('enable emits install_activated (once ever) + telemetry_toggled', () => {
    telemetry.enable();
    let names = readEvents().map((e) => e.event);
    expect(names).toEqual(['install_activated', 'telemetry_toggled']);
    telemetry.disable();
    telemetry.enable(); // re-enable: install_activated must NOT repeat
    names = readEvents().map((e) => e.event);
    expect(names.filter((n) => n === 'install_activated')).toHaveLength(1);
  });

  it('every emitted event validates against schema v1', () => {
    telemetry.enable();
    telemetry.emit('index_built', { docs: 3, tokens_est: 900, ms: 42, cache_hit: true }, '/corpus/a');
    telemetry.emit('query', { type: 'multihop', latency_ms: 150, k: 5, deprecated_flag_shown: true, rerank: true }, '/corpus/a');
    telemetry.emit('status_run', { stale: 2, broken_links: 1, orphans: 0 }, '/corpus/a');
    const events = readEvents();
    expect(events.length).toBeGreaterThanOrEqual(5);
    for (const e of events) expect(() => validateEvent(e)).not.toThrow();
  });

  it('rejects malformed events at the schema gate', () => {
    expect(() =>
      validateEvent({
        v: 1, ts: 't', install_id: 'i', bundle_id: 'b', os: 'darwin', node: 'v22',
        corelore_version: '0.0.1', event: 'query',
        props: { type: 'lookup', latency_ms: 1, k: 5, deprecated_flag_shown: false, rerank: true, sneaky_text: 'the query' },
      } as never),
    ).toThrow(/unexpected prop/);
    expect(() =>
      validateEvent({
        v: 2, ts: 't', install_id: 'i', bundle_id: 'b', os: 'darwin', node: 'v22',
        corelore_version: '0.0.1', event: 'query', props: {},
      } as never),
    ).toThrow(/schema version/);
  });
});

describe('NO content leaves the machine (spec grep test)', () => {
  it('events never contain content, titles, query text, or paths', () => {
    const MARKERS = {
      corpusPath: '/Users/secret-person/private-vault-xyzzy',
      docTitle: 'Codename Bluebird Launch Plan',
      docContent: 'the acquisition closes on friday PLUGH',
      queryText: 'when does codename bluebird acquisition close XYZZY',
    };
    telemetry.enable();
    telemetry.emit('index_built', { docs: 7, tokens_est: 4200, ms: 99, cache_hit: false }, MARKERS.corpusPath);
    // The query event logs ONLY the classified type — by construction the text cannot appear.
    telemetry.emit(
      'query',
      { type: 'lookup', latency_ms: 12, k: 5, deprecated_flag_shown: false, rerank: true },
      MARKERS.corpusPath,
    );
    const raw = readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8');
    for (const marker of Object.values(MARKERS)) {
      expect(raw).not.toContain(marker);
      for (const word of marker.split(/[\s/-]+/).filter((w) => w.length > 4)) {
        expect(raw.toLowerCase()).not.toContain(word.toLowerCase());
      }
    }
  });

  it('bundle_id is a stable 12-char hash that differs across installs (path never recoverable)', () => {
    telemetry.enable();
    telemetry.emit('index_built', { docs: 1, tokens_est: 1, ms: 1, cache_hit: false }, '/corpus/a');
    telemetry.emit('index_built', { docs: 1, tokens_est: 1, ms: 1, cache_hit: false }, '/corpus/a');
    telemetry.emit('index_built', { docs: 1, tokens_est: 1, ms: 1, cache_hit: false }, '/corpus/b');
    const ids = readEvents().filter((e) => e.event === 'index_built').map((e) => e.bundle_id);
    expect(ids[0]).toMatch(/^[0-9a-f]{12}$/);
    expect(ids[0]).toBe(ids[1]); // same corpus → same bundle
    expect(ids[0]).not.toBe(ids[2]); // different corpus → different bundle

    const otherInstall = mkdtempSync(path.join(os.tmpdir(), 'corelore-telemetry2-'));
    try {
      const t2 = new Telemetry(otherInstall);
      t2.enable();
      t2.emit('index_built', { docs: 1, tokens_est: 1, ms: 1, cache_hit: false }, '/corpus/a');
      const raw2 = readFileSync(path.join(otherInstall, 'telemetry.jsonl'), 'utf8');
      const other = (JSON.parse(raw2.trim().split('\n').at(-1) ?? '{}') as TelemetryEvent).bundle_id;
      expect(other).not.toBe(ids[0]); // same corpus, different install → different bundle id
    } finally {
      rmSync(otherInstall, { recursive: true, force: true });
    }
  });
});
