import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HUMAN_REVIEWED_FLOOR, provenanceSummary } from './schema.js';
import type { GoldenQuestion } from './schema.js';

/**
 * shields.io endpoint badge (M9). The counter-metric is enforced in code:
 * the badge REFUSES to render below the human-reviewed floor — you cannot
 * mint an accuracy badge from an unreviewed or synthetic-only suite.
 */

export interface BadgeInput {
  goldens: GoldenQuestion[];
  passed: number;
  total: number;
  log: (m: string) => void;
}

export interface ShieldsEndpoint {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
}

export function badgeColor(passed: number, total: number): string {
  if (total === 0) return 'lightgrey';
  const pct = passed / total;
  if (pct === 1) return 'brightgreen';
  if (pct >= 0.9) return 'green';
  if (pct >= 0.75) return 'yellow';
  if (pct >= 0.5) return 'orange';
  return 'red';
}

export function buildBadge(input: BadgeInput): ShieldsEndpoint {
  const prov = provenanceSummary(input.goldens);
  if (!prov.meetsFloor) {
    throw new Error(
      `corelore: refusing to write a badge — ${prov.humanReviewed} human-reviewed questions is below the ` +
        `${HUMAN_REVIEWED_FLOOR}-question floor for public accuracy claims (see docs/EVALS.md). ` +
        `Add hand-written questions or approve more synthetic candidates first.`,
    );
  }
  return {
    schemaVersion: 1,
    label: 'knowledge',
    message: `${input.passed}/${input.total} passing`,
    color: badgeColor(input.passed, input.total),
  };
}

export function writeBadge(file: string, input: BadgeInput): void {
  const badge = buildBadge(input);
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify(badge, null, 2) + '\n');
  input.log(
    `badge written to ${file} — host it and point shields.io at it:\n` +
      `  ![knowledge](https://img.shields.io/endpoint?url=<raw-url-to-${path.basename(file)}>)`,
  );
}
