/**
 * Per-user iMessage connector config — persisted to
 * `<stateDir>/imessage-config.json`. Currently just the backfill
 * window chosen at Connect time (D5). Default 365 days matches the
 * connector's hard-coded default.
 *
 * Schema is intentionally tolerant of garbage: missing file, malformed
 * JSON, or out-of-range values all fall back to defaults so a corrupt
 * config never blocks Connect.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/imessageBackfill.js';

export { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS };

export interface ImessageConfig {
  backfillDays: number;
}

function configPath(stateDir: string): string {
  return join(stateDir, 'imessage-config.json');
}

function isValidDays(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(n);
}

export function readImessageConfig(stateDir: string): ImessageConfig {
  const p = configPath(stateDir);
  if (!existsSync(p)) return { backfillDays: DEFAULT_BACKFILL_DAYS };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    if (
      raw &&
      typeof raw === 'object' &&
      'backfillDays' in raw &&
      isValidDays((raw as { backfillDays: unknown }).backfillDays)
    ) {
      return { backfillDays: (raw as { backfillDays: number }).backfillDays };
    }
  } catch {
    // fall through
  }
  return { backfillDays: DEFAULT_BACKFILL_DAYS };
}

export function writeImessageConfig(stateDir: string, cfg: ImessageConfig): void {
  const days = isValidDays(cfg.backfillDays) ? cfg.backfillDays : DEFAULT_BACKFILL_DAYS;
  const p = configPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ backfillDays: days }, null, 2));
}
