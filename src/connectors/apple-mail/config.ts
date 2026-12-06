/**
 * Per-user Apple Mail connector config — persisted to
 * `<stateDir>/apple-mail-config.json`. v1 stores only the backfill window
 * (D3) chosen at Connect time. Default 365 days matches the connector's
 * hard-coded default.
 *
 * Schema is intentionally tolerant of garbage: missing file, malformed
 * JSON, or out-of-range values all fall back to defaults so a corrupt
 * config never blocks Connect. Mirror of `imessage/config.ts`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALLOWED_MAIL_BACKFILL_DAYS, DEFAULT_MAIL_BACKFILL_DAYS } from '../../shared/web/appleMailBackfill.js';

export { ALLOWED_MAIL_BACKFILL_DAYS, DEFAULT_MAIL_BACKFILL_DAYS };

export interface AppleMailConfig {
  backfillDays: number;
}

function configPath(stateDir: string): string {
  return join(stateDir, 'apple-mail-config.json');
}

function isValidDays(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && (ALLOWED_MAIL_BACKFILL_DAYS as readonly number[]).includes(n);
}

export function readAppleMailConfig(stateDir: string): AppleMailConfig {
  const p = configPath(stateDir);
  if (!existsSync(p)) return { backfillDays: DEFAULT_MAIL_BACKFILL_DAYS };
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
  return { backfillDays: DEFAULT_MAIL_BACKFILL_DAYS };
}

export function writeAppleMailConfig(stateDir: string, cfg: AppleMailConfig): void {
  const days = isValidDays(cfg.backfillDays) ? cfg.backfillDays : DEFAULT_MAIL_BACKFILL_DAYS;
  const p = configPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ backfillDays: days }, null, 2));
}
