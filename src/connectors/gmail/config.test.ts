import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_BACKFILL_DAYS,
  deleteGmailConfig,
  forgetGmailWindow,
  gmailConfigPath,
  gmailWindowDays,
  readGmailConfig,
  writeGmailWindow,
} from './config.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-gmail-config-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('gmail config', () => {
  it('missing file → default, no accounts', () => {
    expect(readGmailConfig(dir)).toEqual({ backfillDays: DEFAULT_BACKFILL_DAYS, accounts: {} });
    expect(gmailWindowDays(dir, 'me@gmail.com')).toBe(DEFAULT_BACKFILL_DAYS);
  });
  it('round-trips an allowed value as the next default', () => {
    writeGmailWindow(dir, 90);
    expect(readGmailConfig(dir)).toEqual({ backfillDays: 90, accounts: {} });
  });
  it('clamps an out-of-range write to the default', () => {
    writeGmailWindow(dir, 17, 'me@gmail.com');
    expect(readGmailConfig(dir)).toEqual({
      backfillDays: DEFAULT_BACKFILL_DAYS,
      accounts: { 'me@gmail.com': DEFAULT_BACKFILL_DAYS },
    });
  });
  it('malformed JSON → default, never throws', () => {
    writeFileSync(gmailConfigPath(dir), '{not json');
    expect(readGmailConfig(dir)).toEqual({ backfillDays: DEFAULT_BACKFILL_DAYS, accounts: {} });
  });
  it('reads a v1 file as the default with no accounts', () => {
    writeFileSync(gmailConfigPath(dir), JSON.stringify({ backfillDays: 730 }));
    expect(readGmailConfig(dir)).toEqual({ backfillDays: 730, accounts: {} });
    expect(gmailWindowDays(dir, 'me@gmail.com')).toBe(730);
  });
  it('keeps a window per account: connecting another account never changes an existing one', () => {
    writeGmailWindow(dir, 730, 'me@gmail.com');
    writeGmailWindow(dir, 90, 'me@work.com');
    expect(gmailWindowDays(dir, 'me@gmail.com')).toBe(730);
    expect(gmailWindowDays(dir, 'me@work.com')).toBe(90);
    expect(readGmailConfig(dir).backfillDays).toBe(90);
    expect(JSON.parse(readFileSync(gmailConfigPath(dir), 'utf8'))).toMatchObject({ version: 2 });
    writeFileSync(
      gmailConfigPath(dir),
      JSON.stringify({ version: 2, backfillDays: 90, accounts: { 'me@gmail.com': 730, bad: 17 } }),
    );
    expect(readGmailConfig(dir).accounts).toEqual({ 'me@gmail.com': 730 });
  });
  it("forgets one account's window, keeping the default and the others", () => {
    writeGmailWindow(dir, 730, 'me@gmail.com');
    writeGmailWindow(dir, 90, 'me@work.com');
    forgetGmailWindow(dir, 'me@work.com');
    forgetGmailWindow(dir, 'me@work.com');
    expect(readGmailConfig(dir)).toEqual({ backfillDays: 90, accounts: { 'me@gmail.com': 730 } });
  });
  it('deleteGmailConfig removes the file and is idempotent', () => {
    writeGmailWindow(dir, 180);
    deleteGmailConfig(dir);
    expect(existsSync(gmailConfigPath(dir))).toBe(false);
    deleteGmailConfig(dir);
  });
});
