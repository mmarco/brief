/**
 * Per-user WhatsApp config, persisted to `<stateDir>/whatsapp-config.json`
 * (add-whatsapp-source). v1: `backfillDays` is the window the next Add
 * WhatsApp account offers; `accounts` holds the window each account (keyed
 * `whatsapp:<E.164>`) was imported with. Windows come from the one module
 * src/shared/web/backfillWindow.ts.
 *
 * Tolerant of garbage like the other connector configs: a missing file,
 * malformed JSON or an unknown window reads as the defaults, so a corrupt
 * config never blocks linking.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow.js';

export interface WhatsappConfig {
  backfillDays: number;
  accounts: Record<string, number>;
}

export function whatsappConfigPath(stateDir: string): string {
  return join(stateDir, 'whatsapp-config.json');
}

export function isValidWhatsappDays(n: unknown): n is number {
  return typeof n === 'number' && (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(n);
}

export function readWhatsappConfig(stateDir: string): WhatsappConfig {
  const fallback = (): WhatsappConfig => ({ backfillDays: DEFAULT_BACKFILL_DAYS, accounts: {} });
  const p = whatsappConfigPath(stateDir);
  if (!existsSync(p)) return fallback();
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback();
    const record = raw as { backfillDays?: unknown; accounts?: unknown };
    const accounts: Record<string, number> = {};
    if (record.accounts && typeof record.accounts === 'object' && !Array.isArray(record.accounts))
      for (const [key, days] of Object.entries(record.accounts as Record<string, unknown>))
        if (isValidWhatsappDays(days)) accounts[key] = days;
    return {
      backfillDays: isValidWhatsappDays(record.backfillDays) ? record.backfillDays : DEFAULT_BACKFILL_DAYS,
      accounts,
    };
  } catch {
    return fallback();
  }
}

/** The window one account imports with: its own, else the one the next link offers. */
export function whatsappWindowDays(config: WhatsappConfig, accountKey: string): number {
  return config.accounts[accountKey] ?? config.backfillDays;
}

export function writeWhatsappConfig(stateDir: string, config: WhatsappConfig): void {
  const accounts: Record<string, number> = {};
  for (const [key, days] of Object.entries(config.accounts)) if (isValidWhatsappDays(days)) accounts[key] = days;
  const p = whatsappConfigPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  // Write beside, then rename: a crash mid-write never leaves a torn file that reads back as defaults (a shorter window).
  const temp = `${p}.${process.pid}.tmp`;
  writeFileSync(
    temp,
    JSON.stringify(
      {
        version: 1,
        backfillDays: isValidWhatsappDays(config.backfillDays) ? config.backfillDays : DEFAULT_BACKFILL_DAYS,
        accounts,
      },
      null,
      2,
    ),
  );
  renameSync(temp, p);
}

/** Record the window an account imports with (Add WhatsApp account, or a changed window). */
export function setWhatsappAccountWindow(stateDir: string, accountKey: string, days: number): void {
  if (!isValidWhatsappDays(days)) throw new Error('invalid-whatsapp-window');
  const config = readWhatsappConfig(stateDir);
  writeWhatsappConfig(stateDir, { backfillDays: days, accounts: { ...config.accounts, [accountKey]: days } });
}
