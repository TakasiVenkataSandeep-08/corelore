import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cacheRoot } from '../core/paths.js';
import { VERSION } from '../version.js';

/**
 * Opt-in, content-free telemetry (TELEMETRY.md, ADR-005). Binding rules:
 * default OFF; NEVER record document content, file paths, query text, or
 * titles; every event is written locally to telemetry.jsonl so users can audit
 * exactly what would be sent; the uploader ships DISABLED until ADR-008.
 */

export const SCHEMA_VERSION = 1;

export type EventName =
  | 'install_activated'
  | 'index_built'
  | 'query'
  | 'status_run'
  | 'telemetry_toggled'
  | 'eval_run'
  | 'eval_init';

/** Allowed props per event — the schema that tests validate against. Content-free by construction. */
export const EVENT_PROPS: Record<EventName, Record<string, 'string' | 'number' | 'boolean'>> = {
  install_activated: {},
  index_built: { docs: 'number', tokens_est: 'number', ms: 'number', cache_hit: 'boolean' },
  query: {
    type: 'string',
    latency_ms: 'number',
    k: 'number',
    deprecated_flag_shown: 'boolean',
    rerank: 'boolean',
  },
  status_run: { stale: 'number', broken_links: 'number', orphans: 'number' },
  telemetry_toggled: { enabled: 'boolean' },
  // Phase 1 (schema v2 events): counts only — no questions, answers, or doc content.
  eval_run: { questions: 'number', passed: 'number', grounded: 'boolean', ms: 'number' },
  eval_init: { docs_sampled: 'number', candidates: 'number', ms: 'number' },
};

export interface TelemetryEvent {
  v: number;
  ts: string;
  install_id: string;
  bundle_id: string;
  os: string;
  node: string;
  corelore_version: string;
  event: EventName;
  props: Record<string, string | number | boolean>;
}

/** Throws with a reason when an event does not conform to schema v1. */
export function validateEvent(e: TelemetryEvent): void {
  if (e.v !== SCHEMA_VERSION) throw new Error(`unknown schema version ${e.v}`);
  for (const field of ['ts', 'install_id', 'bundle_id', 'os', 'node', 'corelore_version'] as const) {
    if (typeof e[field] !== 'string' || e[field].length === 0) throw new Error(`missing ${field}`);
  }
  const allowed = EVENT_PROPS[e.event] as Record<string, string> | undefined;
  if (!allowed) throw new Error(`unknown event "${e.event}"`);
  const keys = Object.keys(e.props);
  const allowedKeys = Object.keys(allowed);
  for (const k of keys) {
    if (!allowedKeys.includes(k)) throw new Error(`event ${e.event}: unexpected prop "${k}"`);
    if (typeof e.props[k] !== allowed[k]) throw new Error(`event ${e.event}: prop "${k}" must be ${allowed[k]}`);
  }
  for (const k of allowedKeys) {
    if (!(k in e.props)) throw new Error(`event ${e.event}: missing prop "${k}"`);
  }
}

interface TelemetryConfig {
  enabled: boolean;
  installId?: string;
  hintShown?: boolean;
}

export class Telemetry {
  private readonly configPath: string;
  private readonly eventsPath: string;

  constructor(private readonly dir: string = cacheRoot()) {
    this.configPath = path.join(dir, 'telemetry.json');
    this.eventsPath = path.join(dir, 'telemetry.jsonl');
  }

  private loadConfig(): TelemetryConfig {
    try {
      return JSON.parse(readFileSync(this.configPath, 'utf8')) as TelemetryConfig;
    } catch {
      return { enabled: false };
    }
  }

  private saveConfig(cfg: TelemetryConfig): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.configPath, JSON.stringify(cfg, null, 2));
  }

  isEnabled(): boolean {
    return this.loadConfig().enabled;
  }

  enable(): string {
    const cfg = this.loadConfig();
    const firstActivation = !cfg.installId;
    cfg.installId ??= randomUUID();
    cfg.enabled = true;
    this.saveConfig(cfg);
    if (firstActivation) this.emit('install_activated', {});
    this.emit('telemetry_toggled', { enabled: true });
    return 'corelore: telemetry ON — anonymous usage counts only, never content. Local audit log: ' + this.eventsPath;
  }

  disable(): string {
    const cfg = this.loadConfig();
    if (cfg.enabled) this.emit('telemetry_toggled', { enabled: false });
    cfg.enabled = false;
    this.saveConfig(cfg);
    return 'corelore: telemetry OFF';
  }

  statusLine(): string {
    const cfg = this.loadConfig();
    return cfg.enabled
      ? `corelore: telemetry is ON (opt-in). Events: ${this.eventsPath} — the uploader is DISABLED (no endpoint exists yet); nothing is transmitted.`
      : 'corelore: telemetry is OFF (default). Enable with `corelore telemetry on` — anonymous usage counts only, never content.';
  }

  /** One-line consent hint on first `serve` only; persists so it never nags again. */
  serveConsentHint(): string | null {
    const cfg = this.loadConfig();
    if (cfg.enabled || cfg.hintShown) return null;
    cfg.hintShown = true;
    this.saveConfig(cfg);
    return 'corelore: opt-in telemetry is OFF. `corelore telemetry on` shares anonymous usage counts (never your content or queries) to guide development. This hint will not repeat.';
  }

  /**
   * Append an event when enabled. `corpusPath` is hashed with the install id
   * into bundle_id — the path itself NEVER leaves the machine (or this method).
   */
  emit(
    event: EventName,
    props: Record<string, string | number | boolean>,
    corpusPath?: string,
  ): void {
    const cfg = this.loadConfig();
    if (!cfg.enabled && event !== 'install_activated' && event !== 'telemetry_toggled') return;
    if (!cfg.installId) return;
    const bundleId = corpusPath
      ? createHash('sha256').update(cfg.installId).update(path.resolve(corpusPath)).digest('hex').slice(0, 12)
      : 'none';
    const record: TelemetryEvent = {
      v: SCHEMA_VERSION,
      ts: new Date().toISOString(),
      install_id: cfg.installId,
      bundle_id: bundleId,
      os: process.platform,
      node: process.version,
      corelore_version: VERSION,
      event,
      props,
    };
    validateEvent(record);
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(this.eventsPath, JSON.stringify(record) + '\n');
    } catch {
      // Telemetry must never break the product — an unwritable cache dir is
      // the user's prerogative, not our crash.
    }
  }

  /** Uploader stub — hard-disabled; no upload endpoint exists yet. Never networks. */
  maybeUpload(): string {
    return 'corelore: telemetry upload is DISABLED (no endpoint exists yet) — events stay local in ' + this.eventsPath;
  }
}
