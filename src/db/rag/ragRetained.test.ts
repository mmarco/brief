/**
 * Search over retained and purged records (retain-deleted-source-records review follow-ups): the projector withdraws
 * the document of a record Deleted at source with nothing retained instead of retrying a read that can never succeed,
 * and the semantic leg applies the same retrieval eligibility as the lexical one.
 */
import { afterEach, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import { enqueueProjection } from '../source/sourceProjection';
import { getSourceConnection } from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { acceptRecordDeletion, previewRecordDeletion } from '../source/sourceRecordPurge';
import { fakeVec, withVec } from './testing';
import { vecBlob } from './schema';
import { runRagSearch } from './search';

let h: RetentionFixture | undefined;
afterEach(() => {
  h?.close();
  h = undefined;
});

it('withdraws the document of a record Deleted at source without a version, and never retries it', async () => {
  h = createRetentionFixture('gmail');
  const { recordId } = h.deliver('a', 'held words');
  await h.drainProjection();
  const documents = () => h!.db.prepare('SELECT count(*) n FROM rag_documents WHERE record_id=?').get(recordId);
  expect(documents()).toEqual({ n: 1 });

  // Deleted at source with nothing retained while the registry row stays live (a WhatsApp tombstone's shape).
  expect(
    h.db
      .prepare(
        "UPDATE source_record_lifecycle SET state='deleted-at-source',epoch=epoch+1,current_version_id=NULL WHERE record_id=?",
      )
      .run(recordId).changes,
  ).toBe(1);
  enqueueProjection(h.db, getSourceRecord(h.db, recordId)!, getSourceConnection(h.db, h.accountId).generation);
  await h.drainProjection();

  expect(documents()).toEqual({ n: 0 });
  expect(
    h.db.prepare("SELECT count(*) n FROM source_projection_work WHERE record_id=? AND target_id='rag'").get(recordId),
  ).toEqual({ n: 0 });
});

it('the semantic leg answers current and retained records only, never one whose Delete from Brief was accepted', async () => {
  h = createRetentionFixture('gmail');
  withVec(h.db);
  const kept = h.deliver('kept', 'needle current');
  const gone = h.deliver('gone', 'needle retained');
  const purged = h.deliver('purged', 'needle purged');
  h.proveDeletion('gone');
  await h.drainProjection();
  const insert = h.db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const row of h.db.prepare('SELECT id FROM rag_chunks').all() as Array<{ id: number }>)
    insert.run(BigInt(row.id), vecBlob(fakeVec('needle')));
  // Accepted, before the purge's pages or the projector ran: the document and its vectors are still stored.
  acceptRecordDeletion(h.db, previewRecordDeletion(h.db, purged.recordId)!, Date.now());
  expect(h.db.prepare('SELECT count(*) n FROM rag_chunks WHERE record_id=?').get(purged.recordId)).not.toEqual({
    n: 0,
  });

  const hits = runRagSearch(h.db, 'needle', 10, 'semantic', fakeVec('needle'), 'model-unavailable').hits;
  expect(hits.every((x) => x.matchedBy === 'semantic')).toBe(true);
  expect(hits.map((x) => x.recordId).sort()).toEqual([kept.recordId, gone.recordId].sort());
  expect(hits.find((x) => x.recordId === gone.recordId)?.sourceStatus.state).toBe('deleted-at-source');
});
