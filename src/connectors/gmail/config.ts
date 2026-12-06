/**
 * Per-user Gmail connector config — persisted to `<stateDir>/gmail-config.json`.
 * v2 (add-multiple-google-accounts): `backfillDays` is the window the next
 * Connect offers, and `accounts` holds the window each Google account was
 * connected with, which its first import and later checks keep using. A v1
 * file (`{backfillDays}` only) reads as the default with no accounts.
 *
 * Tolerant of garbage: missing file, malformed JSON, or out-of-range values
 * fall back to defaults so a corrupt config never blocks Connect. Same shape
 * as `apple-mail/config.ts` / `imessage/config.ts` (third copy, accepted in
 * the Inc 12 review — consolidation is a declined TODO).
 *
 * There is no "paused" marker any more: a cancelled Gmail account is disabled
 * with its credential kept, and boot resumes only enabled accounts. The old
 * `gmail-paused` file is removed at boot (LEGACY_DERIVED_PATHS).
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow.js';

export { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS };

export interface GmailConfig {
  /** The window the next Connect offers. */
  backfillDays: number;
  /** Each connected Google account's own window, by account key. */
  accounts: Record<string, number>;
}

export function gmailConfigPath(stateDir: string): string {
  return join(stateDir, 'gmail-config.json');
}

function isValidDays(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(n);
}

export function readGmailConfig(stateDir: string): GmailConfig {
  const p = gmailConfigPath(stateDir);
  const fallback = (): GmailConfig => ({ backfillDays: DEFAULT_BACKFILL_DAYS, accounts: {} });
  if (!existsSync(p)) return fallback();
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return fallback();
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

function writeConfig(stateDir: string, cfg: GmailConfig): void {
  const p = gmailConfigPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ version: 2, backfillDays: cfg.backfillDays, accounts: cfg.accounts }, null, 2));
}

/** The window one Google account imports with: its own, else the default the next Connect offers. */
export function gmailWindowDays(stateDir: string, key: string): number {
  const cfg = readGmailConfig(stateDir);
  return cfg.accounts[key] ?? cfg.backfillDays;
}

/**
 * Connect: the chosen window becomes the next default. With an account key
 * it is also that account's own window; other accounts keep theirs.
 */
export function writeGmailWindow(stateDir: string, days: number, key?: string): void {
  const value = isValidDays(days) ? days : DEFAULT_BACKFILL_DAYS;
  const cfg = readGmailConfig(stateDir);
  writeConfig(stateDir, {
    backfillDays: value,
    accounts: key === undefined ? cfg.accounts : { ...cfg.accounts, [key]: value },
  });
}

/** Deleting an account's data: its window goes; the default and other accounts stay. */
export function forgetGmailWindow(stateDir: string, key: string): void {
  const cfg = readGmailConfig(stateDir);
  if (!(key in cfg.accounts)) return;
  const { [key]: _gone, ...accounts } = cfg.accounts;
  writeConfig(stateDir, { backfillDays: cfg.backfillDays, accounts });
}

export function deleteGmailConfig(stateDir: string): void {
  const p = gmailConfigPath(stateDir);
  if (existsSync(p)) unlinkSync(p);
}
