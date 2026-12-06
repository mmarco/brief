/**
 * Per-user Slack config, persisted to `<stateDir>/slack-config.json`
 * (add-slack-source). v1: `backfillDays` is the window the next Add
 * Slack workspace offers; `accounts` holds the window each account (keyed
 * `slack:<team>:<user>`) was imported with. Windows come from the one module
 * src/shared/web/backfillWindow.ts.
 *
 * Tolerant of garbage like the other connector configs: a missing file,
 * malformed JSON or an unknown window reads as the defaults, so a corrupt
 * config never blocks a sign-in.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow.js';

export interface SlackConfig {
  backfillDays: number;
  accounts: Record<string, number>;
}

export function slackConfigPath(stateDir: string): string {
  return join(stateDir, 'slack-config.json');
}

export function isValidSlackDays(n: unknown): n is number {
  return typeof n === 'number' && (ALLOWED_BACKFILL_DAYS as readonly number[]).includes(n);
}

export function readSlackConfig(stateDir: string): SlackConfig {
  const fallback = (): SlackConfig => ({ backfillDays: DEFAULT_BACKFILL_DAYS, accounts: {} });
  const p = slackConfigPath(stateDir);
  if (!existsSync(p)) return fallback();
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback();
    const record = raw as { backfillDays?: unknown; accounts?: unknown };
    const accounts: Record<string, number> = {};
    if (record.accounts && typeof record.accounts === 'object' && !Array.isArray(record.accounts))
      for (const [key, days] of Object.entries(record.accounts as Record<string, unknown>))
        if (isValidSlackDays(days)) accounts[key] = days;
    return {
      backfillDays: isValidSlackDays(record.backfillDays) ? record.backfillDays : DEFAULT_BACKFILL_DAYS,
      accounts,
    };
  } catch {
    return fallback();
  }
}

/** The window one account imports with: its own, else the one the next sign-in offers. */
export function slackWindowDays(config: SlackConfig, accountKey: string): number {
  return config.accounts[accountKey] ?? config.backfillDays;
}

export function writeSlackConfig(stateDir: string, config: SlackConfig): void {
  const accounts: Record<string, number> = {};
  for (const [key, days] of Object.entries(config.accounts)) if (isValidSlackDays(days)) accounts[key] = days;
  const p = slackConfigPath(stateDir);
  mkdirSync(dirname(p), { recursive: true });
  // Write beside, then rename: a crash mid-write never leaves a torn file that reads back as defaults (a shorter window).
  const temp = `${p}.${process.pid}.tmp`;
  writeFileSync(
    temp,
    JSON.stringify(
      {
        version: 1,
        backfillDays: isValidSlackDays(config.backfillDays) ? config.backfillDays : DEFAULT_BACKFILL_DAYS,
        accounts,
      },
      null,
      2,
    ),
  );
  renameSync(temp, p);
}

/** Record the window an account imports with (Add Slack workspace, or a changed window). */
export function setSlackAccountWindow(stateDir: string, accountKey: string, days: number): void {
  if (!isValidSlackDays(days)) throw new Error('invalid-slack-window');
  const config = readSlackConfig(stateDir);
  writeSlackConfig(stateDir, { backfillDays: days, accounts: { ...config.accounts, [accountKey]: days } });
}
