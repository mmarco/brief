import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_BACKFILL_DAYS, readImessageConfig, writeImessageConfig } from './config.js';

describe('imessage config round-trip', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'imsg-cfg-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('missing file → default', () => {
    expect(readImessageConfig(dir)).toEqual({
      backfillDays: DEFAULT_BACKFILL_DAYS,
    });
  });

  test('write → read round-trips an allowed value', () => {
    writeImessageConfig(dir, { backfillDays: 90 });
    expect(readImessageConfig(dir)).toEqual({ backfillDays: 90 });
  });

  test('malformed JSON → default', () => {
    writeFileSync(join(dir, 'imessage-config.json'), '{not json');
    expect(readImessageConfig(dir)).toEqual({
      backfillDays: DEFAULT_BACKFILL_DAYS,
    });
  });

  test('out-of-range value → default', () => {
    writeFileSync(join(dir, 'imessage-config.json'), JSON.stringify({ backfillDays: 99999 }));
    expect(readImessageConfig(dir)).toEqual({
      backfillDays: DEFAULT_BACKFILL_DAYS,
    });
  });

  test('write coerces invalid input to default', () => {
    writeImessageConfig(dir, { backfillDays: 7 as unknown as number });
    expect(readImessageConfig(dir)).toEqual({
      backfillDays: DEFAULT_BACKFILL_DAYS,
    });
  });
});
