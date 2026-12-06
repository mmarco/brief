import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import {
  forgetOutlookMailWindow,
  outlookMailConfigPath,
  outlookMailWindowDays,
  writeOutlookMailWindow,
} from './config';

const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad:me@outlook.com';
const WORK = '11111111-1111-1111-1111-111111111111:me@contoso.com';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-outlook-mail-config-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('outlook mail config', () => {
  it('missing file → the default window', () => {
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(DEFAULT_BACKFILL_DAYS);
  });
  it('malformed JSON or a non-object → the default, never throws', () => {
    writeFileSync(outlookMailConfigPath(dir), '{not json');
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(DEFAULT_BACKFILL_DAYS);
    writeFileSync(outlookMailConfigPath(dir), '[]');
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(DEFAULT_BACKFILL_DAYS);
  });
  it('a write without a key sets the window the next Connect offers', () => {
    writeOutlookMailWindow(dir, 90);
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(90);
    expect(JSON.parse(readFileSync(outlookMailConfigPath(dir), 'utf8'))).toEqual({
      version: 1,
      backfillDays: 90,
      accounts: {},
    });
  });
  it('an invalid window is written and read as the default', () => {
    writeOutlookMailWindow(dir, 17, PERSONAL);
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(DEFAULT_BACKFILL_DAYS);
    writeFileSync(
      outlookMailConfigPath(dir),
      JSON.stringify({ version: 1, backfillDays: 3, accounts: { [PERSONAL]: 730, [WORK]: 'x' } }),
    );
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(730);
    expect(outlookMailWindowDays(dir, WORK)).toBe(DEFAULT_BACKFILL_DAYS);
  });
  it('keeps a window per account: connecting another account never changes an existing one', () => {
    writeOutlookMailWindow(dir, 730, PERSONAL);
    writeOutlookMailWindow(dir, 90, WORK);
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(730);
    expect(outlookMailWindowDays(dir, WORK)).toBe(90);
    expect(outlookMailWindowDays(dir, 'unknown')).toBe(90);
  });
  it("forgets one account's window, keeping the default and the others", () => {
    writeOutlookMailWindow(dir, 730, PERSONAL);
    writeOutlookMailWindow(dir, 90, WORK);
    forgetOutlookMailWindow(dir, WORK);
    forgetOutlookMailWindow(dir, WORK);
    expect(outlookMailWindowDays(dir, WORK)).toBe(90);
    expect(outlookMailWindowDays(dir, PERSONAL)).toBe(730);
    expect(JSON.parse(readFileSync(outlookMailConfigPath(dir), 'utf8'))).toEqual({
      version: 1,
      backfillDays: 90,
      accounts: { [PERSONAL]: 730 },
    });
  });
});
