/**
 * Per-user Outlook Mail config, persisted to `<stateDir>/outlook-mail-config.json` (v1).
 * `backfillDays` is the window the next Connect offers, and `accounts` holds the
 * window each Microsoft account was connected with, which its first walk and
 * later checks keep using.
 *
 * Tolerant of garbage: a missing file, malformed JSON or an out-of-range value
 * falls back to the default, so a corrupt config never blocks Connect.
 *
 * This is the fourth copy of the same shape (`gmail/config.ts`,
 * `apple-mail/config.ts`, `imessage/config.ts`); not consolidating them is the
 * decision recorded in `gmail/config.ts` (Inc 12 review, a declined TODO).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';

interface OutlookMailConfig {
  /** The window the next Connect offers. */
  backfillDays: number;
  /** Each connected Microsoft account's own window, by account key. */
  accounts: Record<string, number>;
}

export function outlookMailConfigPath(stateDir: string): string {
  return join(stateDir, 'outlook-mail-config.json');
}

function isValidDays(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(n);
}

function readConfig(stateDir: string): OutlookMailConfig {
  const p = outlookMailConfigPath(stateDir);
  const fallback = (): OutlookMailConfig => ({ backfillDays: DEFAULT_BACKFILL_DAYS, accounts: {} });
  if (!existsSync(p)) return fallback();
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback();
    const record = raw as { backfillDays?: unknown; accounts?: unknown };
    const accounts: Record<string, number> = {};
    if (record.accounts && typeof record.accounts === 'object' && !Array.isArray(record.accounts))
      for (const [key, days] of Object.entries(record.accounts as Record<string, unknown>))
        if (isValidDays(days)) accounts[key] = days;
    return { backfillDays: isValidDays(record.backfillDays) ? record.backfillDays : DEFAULT_BACKFILL_DAYS, accounts };
  } catch {
    return fallback();
  }
}

function writeConfig(stateDir: string, cfg: OutlookMailConfig): void {
  const p = outlookMailConfigPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ version: 1, backfillDays: cfg.backfillDays, accounts: cfg.accounts }, null, 2));
}

/** The window one Microsoft account imports with: its own, else the default the next Connect offers. */
export function outlookMailWindowDays(stateDir: string, key: string): number {
  const cfg = readConfig(stateDir);
  return cfg.accounts[key] ?? cfg.backfillDays;
}

/**
 * Connect: the chosen window becomes the next default. With an account key
 * it is also that account's own window; other accounts keep theirs.
 */
export function writeOutlookMailWindow(stateDir: string, days: number, key?: string): void {
  const value = isValidDays(days) ? days : DEFAULT_BACKFILL_DAYS;
  const cfg = readConfig(stateDir);
  writeConfig(stateDir, {
    backfillDays: value,
    accounts: key === undefined ? cfg.accounts : { ...cfg.accounts, [key]: value },
  });
}

/** Deleting an account's data: its window goes; the default and other accounts stay. */
export function forgetOutlookMailWindow(stateDir: string, key: string): void {
  const cfg = readConfig(stateDir);
  if (!(key in cfg.accounts)) return;
  const { [key]: _gone, ...accounts } = cfg.accounts;
  writeConfig(stateDir, { backfillDays: cfg.backfillDays, accounts });
}
