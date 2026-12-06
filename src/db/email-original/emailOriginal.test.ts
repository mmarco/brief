/** The email original view's storage (native-email-rendering D8, D9) on an owned temporary profile. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../index';
import { openAt } from '../testing/openAt';
import {
  cachedImage,
  EMAIL_IMAGE_RETENTION_MS,
  expireEmailImages,
  forgetEmailRecords,
  recordEmailOpen,
  recordImageUses,
  upsertImageCacheEntry,
} from './emailOriginal';

let dir: string, db: Db;
const NOW = Date.UTC(2026, 10, 1);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-email-original-'));
  db = openAt(join(dir, 'brief.db'), 89);
  db.prepare("INSERT INTO source_accounts(id,source,account_key,label) VALUES('a','gmail','k','k')").run();
  for (const id of ['old', 'recent'])
    db.prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES(?,'a',?,'gmail',1,'i',1,'p','live')",
    ).run(id, id);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const cache = (urlHash: string): void =>
  upsertImageCacheEntry(db, {
    urlHash,
    relativePath: `${urlHash.slice(0, 2)}/${urlHash}`,
    contentType: 'image/png',
    byteCount: 10,
    fetchedAt: 0,
  });

it('retains for exactly 365 days', () => {
  expect(EMAIL_IMAGE_RETENTION_MS).toBe(365 * 86_400_000);
});

it('keeps an image opened 365 days minus 1 ms ago and expires one opened 365 days plus 1 ms ago', () => {
  cache('aa1');
  cache('bb2');
  recordImageUses(db, 'recent', ['aa1']);
  recordImageUses(db, 'old', ['bb2']);
  recordEmailOpen(db, 'recent', NOW - EMAIL_IMAGE_RETENTION_MS + 1);
  recordEmailOpen(db, 'old', NOW - EMAIL_IMAGE_RETENTION_MS - 1);
  expect(expireEmailImages(db, NOW)).toEqual([{ urlHash: 'bb2', relativePath: 'bb/bb2' }]);
  expect(cachedImage(db, 'aa1')).toEqual({ relativePath: 'aa/aa1', contentType: 'image/png' });
  expect(cachedImage(db, 'bb2')).toBeNull();
});

it('keeps a shared hash while one user is in the window', () => {
  cache('cc3');
  recordImageUses(db, 'old', ['cc3']);
  recordImageUses(db, 'recent', ['cc3']);
  recordEmailOpen(db, 'old', NOW - 2 * EMAIL_IMAGE_RETENTION_MS);
  recordEmailOpen(db, 'recent', NOW - 1000);
  expect(expireEmailImages(db, NOW)).toEqual([]);
});

it('expires an image that no email uses or that was never opened', () => {
  cache('dd4');
  cache('ee5');
  recordImageUses(db, 'old', ['ee5']);
  expect(
    expireEmailImages(db, NOW)
      .map((e) => e.urlHash)
      .sort(),
  ).toEqual(['dd4', 'ee5']);
});

it('records the latest open and replaces a record’s uses', () => {
  recordEmailOpen(db, 'recent', 5);
  recordEmailOpen(db, 'recent', 9);
  expect(db.prepare("SELECT last_opened_at t FROM email_record_opens WHERE record_id='recent'").get()).toEqual({
    t: 9,
  });
  recordImageUses(db, 'recent', ['x', 'y']);
  recordImageUses(db, 'recent', ['y', 'z', 'z']);
  expect(
    (
      db.prepare("SELECT url_hash h FROM email_image_uses WHERE record_id='recent' ORDER BY h").all() as Array<{
        h: string;
      }>
    ).map((r) => r.h),
  ).toEqual(['y', 'z']);
});

it('forgetEmailRecords removes opens and uses only', () => {
  cache('ff6');
  recordImageUses(db, 'old', ['ff6']);
  recordEmailOpen(db, 'old', NOW);
  forgetEmailRecords(db, ['old']);
  expect(db.prepare('SELECT count(*) n FROM email_record_opens').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT count(*) n FROM email_image_uses').get()).toEqual({ n: 0 });
  expect(cachedImage(db, 'ff6')).not.toBeNull();
});
