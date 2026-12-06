import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_MAIL_BACKFILL_DAYS, readAppleMailConfig, writeAppleMailConfig } from './config.js';

describe('apple-mail config', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  function mk(): string {
    const d = mkdtempSync(join(tmpdir(), 'brief-apple-mail-config-'));
    dirs.push(d);
    return d;
  }

  it('returns default when file missing', () => {
    expect(readAppleMailConfig(mk())).toEqual({ backfillDays: DEFAULT_MAIL_BACKFILL_DAYS });
  });

  it('round-trips a valid value', () => {
    const d = mk();
    writeAppleMailConfig(d, { backfillDays: 180 });
    expect(readAppleMailConfig(d)).toEqual({ backfillDays: 180 });
    expect(existsSync(join(d, 'apple-mail-config.json'))).toBe(true);
  });

  it('clamps out-of-range to default on write', () => {
    const d = mk();
    writeAppleMailConfig(d, { backfillDays: 9999 });
    expect(readAppleMailConfig(d)).toEqual({ backfillDays: DEFAULT_MAIL_BACKFILL_DAYS });
  });

  it('falls back to default when JSON is malformed', () => {
    const d = mk();
    writeFileSync(join(d, 'apple-mail-config.json'), 'not json');
    expect(readAppleMailConfig(d)).toEqual({ backfillDays: DEFAULT_MAIL_BACKFILL_DAYS });
  });

  it('falls back to default when the field is wrong type', () => {
    const d = mk();
    writeFileSync(join(d, 'apple-mail-config.json'), JSON.stringify({ backfillDays: 'huge' }));
    expect(readAppleMailConfig(d)).toEqual({ backfillDays: DEFAULT_MAIL_BACKFILL_DAYS });
  });

  it('writes JSON formatted', () => {
    const d = mk();
    writeAppleMailConfig(d, { backfillDays: 90 });
    const raw = readFileSync(join(d, 'apple-mail-config.json'), 'utf8');
    expect(raw).toMatch(/"backfillDays": 90/);
  });
});
