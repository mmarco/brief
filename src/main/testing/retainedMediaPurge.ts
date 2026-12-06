/**
 * Test-only (retain-deleted-source-records, plan section 7): drive one imported record with a held copy through its
 * source's deletion, the retained-record detail's media read, and Delete from Brief to completion, so a source's
 * tests can show the original store it copied from (Messages attachments, the Mail store) is byte-identical after.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Db } from '../../db/index';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { retainSourceDeletedRecords } from '../../db/source/sourceRepositoryHelpers';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from '../../db/source/sourceRecordPurge';
import type { RecordPurgeStatus } from '../../db/source/sourceRecordPurge';
import { createContentMedia } from '../media/contentMedia';
import { inProcessReader } from '../ipc/testing/reader';
import type { ContentMediaManifest } from '../../shared/web/contentMedia';

/** One digest over every file under `root` (relative path and bytes), symlinks named but never followed. */
export function treeDigest(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name),
        info = lstatSync(path);
      hash.update(relative(root, path) + '\0');
      if (info.isDirectory()) walk(path);
      else if (info.isFile()) hash.update(readFileSync(path));
    }
  };
  walk(root);
  return hash.digest('hex');
}

/**
 * The record is deleted at its source (its own deletion owner), its held copy is read through the retained-record
 * detail, then Delete from Brief runs: worker pages, the source's own file cleanup, and the settle. Returns the
 * retained manifest and the job's final status.
 */
export async function retainThenPurge(
  db: Db,
  recordId: string,
  filesRoot: string,
  cleanupFiles: () => Promise<void>,
): Promise<{ manifest: ContentMediaManifest | null; status: RecordPurgeStatus }> {
  const record = getSourceRecord(db, recordId)!;
  db.transaction(() =>
    retainSourceDeletedRecords(db, RETRIEVAL_REPOSITORIES[record.kind], [record], 0, {
      reason: 'source-deleted',
      sourceDeletedAt: null,
      observedAt: Date.now(),
    }),
  )();
  const media = createContentMedia({ db: () => db, root: () => filesRoot, reader: () => inProcessReader(() => db) });
  const owner = { window: 1, frame: '1:1' };
  try {
    const manifest = await media.prepare(owner, recordId, () => true, undefined, undefined, 'retained-reader');
    const job = acceptRecordDeletion(db, previewRecordDeletion(db, recordId)!, Date.now());
    media.revokeRecordMedia(recordId, job.epoch);
    runRecordPurgePages(db, job.id);
    await cleanupFiles();
    return { manifest, status: runRecordPurgePages(db, job.id) };
  } finally {
    media.dispose();
  }
}
