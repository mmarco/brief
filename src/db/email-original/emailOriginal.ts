/**
 * The email original view's storage (native-email-rendering D8, D9, migration 089). A full reader's open of an email
 * records its time; the images its prepared HTML names are its uses; each downloaded image has one cache row. An image
 * expires when no email that uses it was opened within EMAIL_IMAGE_RETENTION_MS. The stored HTML, the Markdown and
 * every index are never touched here.
 *
 * Main writes these rows (the reader worker opens the database read-only). Account deletion and Delete from Brief
 * keep their source_records rows, so their owners call forgetEmailRecords; the foreign-key cascade covers a real
 * row removal only.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { isRecordPurged } from '../source/sourceLifecycle';

/** 365 days: an image stays while an email that uses it was opened within this long. */
export const EMAIL_IMAGE_RETENTION_MS = 365 * 86_400_000;

export interface ImageCacheEntry {
  urlHash: string;
  relativePath: string;
  contentType: string;
  byteCount: number;
  fetchedAt: number;
}

export function recordEmailOpen(db: Db, recordId: string, now: number): void {
  stmt(
    db,
    `INSERT INTO email_record_opens(record_id,last_opened_at) VALUES(?,?)
     ON CONFLICT(record_id) DO UPDATE SET last_opened_at=max(last_opened_at,excluded.last_opened_at)`,
  ).run(recordId, now);
}

/** Replaces the record's uses with the images its current prepared HTML names. */
export function recordImageUses(db: Db, recordId: string, urlHashes: readonly string[]): void {
  db.transaction(() => {
    stmt(db, 'DELETE FROM email_image_uses WHERE record_id=?').run(recordId);
    const insert = stmt(db, 'INSERT OR IGNORE INTO email_image_uses(record_id,url_hash) VALUES(?,?)');
    for (const hash of urlHashes) insert.run(recordId, hash);
  })();
}

export function upsertImageCacheEntry(db: Db, entry: ImageCacheEntry): void {
  stmt(
    db,
    `INSERT INTO email_image_cache(url_hash,relative_path,content_type,byte_count,fetched_at) VALUES(?,?,?,?,?)
     ON CONFLICT(url_hash) DO UPDATE SET relative_path=excluded.relative_path,content_type=excluded.content_type,
       byte_count=excluded.byte_count,fetched_at=excluded.fetched_at`,
  ).run(entry.urlHash, entry.relativePath, entry.contentType, entry.byteCount, entry.fetchedAt);
}

export function cachedImage(db: Db, urlHash: string): { relativePath: string; contentType: string } | null {
  const row = stmt(db, 'SELECT relative_path,content_type FROM email_image_cache WHERE url_hash=?').get(urlHash) as
    { relative_path: string; content_type: string } | undefined;
  return row ? { relativePath: row.relative_path, contentType: row.content_type } : null;
}

/** Every cached image's hash, for the orphan sweep over the cache directory. */
export function cachedImageHashes(db: Db): string[] {
  return (stmt(db, 'SELECT url_hash FROM email_image_cache').all() as Array<{ url_hash: string }>).map(
    (r) => r.url_hash,
  );
}

/** Deletes the cache rows no recently opened email uses and returns them, so main can delete their files. */
export function expireEmailImages(db: Db, now: number): Array<{ urlHash: string; relativePath: string }> {
  return db.transaction(() => {
    const expired = stmt(
      db,
      `SELECT c.url_hash,c.relative_path FROM email_image_cache c
         WHERE NOT EXISTS (
           SELECT 1 FROM email_image_uses u JOIN email_record_opens o ON o.record_id=u.record_id
           WHERE u.url_hash=c.url_hash AND o.last_opened_at>=?)
         ORDER BY c.url_hash`,
    ).all(now - EMAIL_IMAGE_RETENTION_MS) as Array<{ url_hash: string; relative_path: string }>;
    const remove = stmt(db, 'DELETE FROM email_image_cache WHERE url_hash=?');
    for (const row of expired) remove.run(row.url_hash);
    return expired.map((row) => ({ urlHash: row.url_hash, relativePath: row.relative_path }));
  })();
}

/** Whether a record is live and not deleted from Brief: only then does a downloaded image get a cache row. */
export function isEmailRecordViewable(db: Db, recordId: string): boolean {
  return (
    stmt(db, "SELECT 1 FROM source_records WHERE id=? AND state='live'").get(recordId) !== undefined &&
    !isRecordPurged(db, recordId)
  );
}

const emailStores = new WeakMap<Db, boolean>();
/**
 * Whether this connection's profile has the email original store (migration 089). Every profile `open()` returns
 * does; only historical migration tests hold a profile below 089 (`openAt`) while deletion owners run. Checked once per
 * connection, as hasRetainedVersionStore is.
 */
function hasEmailOriginalStore(db: Db): boolean {
  let known = emailStores.get(db);
  if (known === undefined) {
    known =
      stmt(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='email_record_opens'").get() !== undefined;
    emailStores.set(db, known);
  }
  return known;
}

/** Forgets deleted emails' opens and uses; their images then expire at the next cleanup unless another email uses them. */
export function forgetEmailRecords(db: Db, recordIds: readonly string[]): void {
  if (recordIds.length === 0 || !hasEmailOriginalStore(db)) return;
  const opens = stmt(db, 'DELETE FROM email_record_opens WHERE record_id=?');
  const uses = stmt(db, 'DELETE FROM email_image_uses WHERE record_id=?');
  for (const id of recordIds) {
    opens.run(id);
    uses.run(id);
  }
}
