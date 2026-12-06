/**
 * Brief-owned attachment copies of retained records (retain-deleted-source-records, plan section 7): a Deleted at
 * source record never acquires a missing file (its waiting, failed and in-flight transfers are cancelled at the
 * deletion and never offered, retried or counted again), a replaced attachment's published copy stays owned by the
 * version that held it, and local purge journals every such copy with a receipt.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { getSourceRecord, type SourceRecord } from './sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import { captureSourceVersion, getCurrentSourceVersion } from './sourceVersions';
import { retainSourceDeletedRecords } from './sourceRepositoryHelpers';
import { listSourceSyncSnapshots } from './sourceSyncStatus';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from './sourceRecordPurge';
import { gmailFileEngine } from '../gmail/gmailFiles';
import { outlookMailFileEngine, outlookMailRemainingFiles } from '../outlook-mail/outlookMailFiles';
import { readContentMedia } from '../contentMedia';
import { removeSourceRecords } from './sourceRetention';
import { adoptRetainedAttachmentCopy, retainReplacedAttachmentCopy } from './sourceRecordFiles';
import { readAttachmentFacts } from './sourceAttachments';
import { createRetentionFixture } from '../../index/testing/retainedSourceFixture';
import { pendingWhatsappFile } from '../whatsapp/whatsappFiles';
import { pendingSlackFile } from '../slack/slackFiles';
import { fixturePayload } from '../../index/testing/sourceFixture';
import type { GmailAttachment, SourcePayload } from '../../source/contract';
import { normalizeContent } from '../../shared/node/contentNormalization';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const gmailFile = (partKey: string, size: number): GmailAttachment => ({
  partKey,
  attachmentId: partKey,
  filename: `${partKey}.png`,
  mimeType: 'image/png',
  disposition: 'attachment',
  contentId: null,
  size,
  bodyFormat: null,
  charset: null,
  inlineData: null,
});
const outlookFile = (attachmentId: string) => ({
  attachmentId,
  kind: 'file' as const,
  filename: attachmentId,
  mimeType: 'image/png',
  size: 1,
  isInline: false,
  contentId: null,
  link: null,
});

/** Retain the record's held content as a version, as ingestion does after every write. */
function capture(record: SourceRecord, now = 1): string {
  return db.transaction(
    () => captureSourceVersion(db, record, RETRIEVAL_REPOSITORIES[record.kind].readStored(db, record)!, now).versionId,
  )();
}
/** The source's own authoritative deletion, through the one owner ingestion uses. */
function deleteAtSource(id: string): void {
  const record = getSourceRecord(db, id)!;
  db.transaction(() =>
    retainSourceDeletedRecords(db, RETRIEVAL_REPOSITORIES[record.kind], [record], 0, {
      reason: 'source-deleted',
      sourceDeletedAt: null,
      observedAt: 2,
    }),
  )();
}
/** Rewrite the record with an edited payload (a provider edit), then capture it, in ingestion's order. */
function rewrite(record: SourceRecord, edit: (p: SourcePayload) => void): SourceRecord {
  const repo = RETRIEVAL_REPOSITORIES[record.kind];
  const payload = structuredClone(repo.readStored(db, record)!.payload);
  edit(payload);
  const next = { ...record, revision: record.revision + 1 };
  db.transaction(() => {
    db.prepare('UPDATE source_records SET revision=? WHERE id=?').run(next.revision, record.id);
    repo.write(db, next, { payload, normalized: normalizeContent(payload) });
    captureSourceVersion(db, next, repo.readStored(db, next)!, 3);
  })();
  return next;
}
const attachmentIds = (table: string, recordId: string): string[] =>
  (db.prepare(`SELECT id FROM ${table} WHERE record_id=? ORDER BY id`).all(recordId) as Array<{ id: string }>).map(
    (r) => r.id,
  );
const jobState = (table: string, id: string): { state: string; error_code: string | null } =>
  db.prepare(`SELECT state,error_code FROM ${table} WHERE attachment_id=?`).get(id) as {
    state: string;
    error_code: string | null;
  };

describe('a source deletion acquires nothing', () => {
  it('cancels the record’s waiting, failed and in-flight downloads, and none is offered, retried or counted again', () => {
    const deleted = seedRecord(db, 'gmail', 'deleted', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [gmailFile('a', 1), gmailFile('b', 2), gmailFile('c', 3)];
      },
    });
    const kept = seedRecord(db, 'gmail', 'kept', {
      accountId: deleted.account_id,
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [gmailFile('k', 4)];
      },
    });
    capture(deleted);
    const [a, b, c] = attachmentIds('gmail_attachments', deleted.id) as [string, string, string];
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='failed',error_code='gmail-offline' WHERE attachment_id=?",
    ).run(b);
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloading',phase='writing',temp_path=?,relative_path=? WHERE attachment_id=?",
    ).run(`${deleted.account_id}/.brief-transfer-x.tmp`, `${deleted.account_id}/c.png`, c);
    const before = listSourceSyncSnapshots(db, 0, deleted.account_id)[0]!;
    expect(before).toMatchObject({ filePending: 3, fileFailed: 1 });

    deleteAtSource(deleted.id);

    for (const id of [a, b, c])
      expect(jobState('gmail_attachment_downloads', id)).toEqual({ state: 'cancelled', error_code: 'source-deleted' });
    // The in-flight transfer's staging path is journaled; nothing it writes can publish.
    expect(
      db
        .prepare('SELECT relative_path FROM gmail_file_cleanup WHERE account_id=? ORDER BY relative_path')
        .all(deleted.account_id),
    ).toEqual([
      { relative_path: `${deleted.account_id}/.brief-transfer-x.tmp` },
      { relative_path: `${deleted.account_id}/c.png` },
    ]);
    expect(gmailFileEngine.pending(db, deleted.account_id)?.id).toBe(attachmentIds('gmail_attachments', kept.id)[0]);
    expect(() => gmailFileEngine.change(db, a, 'retry')).toThrow('gmail-file-not-retryable');
    expect(listSourceSyncSnapshots(db, 0, deleted.account_id)[0]).toMatchObject({ filePending: 1, fileFailed: 0 });

    // A job of a retained record that reads waiting again (a row an older build wrote) is still never offered or counted.
    db.prepare("UPDATE gmail_attachment_downloads SET state='pending',error_code=NULL WHERE attachment_id=?").run(a);
    db.prepare("UPDATE gmail_attachment_downloads SET state='failed' WHERE attachment_id=?").run(b);
    db.prepare("UPDATE gmail_attachment_downloads SET state='pending' WHERE attachment_id=?").run(
      attachmentIds('gmail_attachments', kept.id)[0],
    );
    db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded' WHERE attachment_id=?").run(
      attachmentIds('gmail_attachments', kept.id)[0],
    );
    expect(gmailFileEngine.pending(db, deleted.account_id)).toBeUndefined();
    expect(() =>
      gmailFileEngine.claim(db, a, getSourceConnectionGeneration(deleted.account_id), 'tmp', 'path'),
    ).toThrow('stale-gmail-file');
    expect(listSourceSyncSnapshots(db, 0, deleted.account_id)[0]).toMatchObject({ filePending: 0, fileFailed: 0 });
  });

  it('excludes a deleted Outlook message’s waiting files from the Settings count', () => {
    const r = seedRecord(db, 'outlook-mail', 'deleted', {
      edit: (p) => {
        if (p.source === 'outlook-mail') p.attachments = [outlookFile('one.png'), outlookFile('two.png')];
      },
    });
    capture(r);
    expect(outlookMailRemainingFiles(db, r.account_id)).toBe('2');
    deleteAtSource(r.id);
    expect(outlookMailRemainingFiles(db, r.account_id)).toBe('');
    for (const id of attachmentIds('outlook_mail_attachments', r.id))
      expect(jobState('outlook_mail_attachment_downloads', id).state).toBe('cancelled');
    expect(outlookMailFileEngine.pending(db, r.account_id)).toBeUndefined();
  });

  it('keeps a held copy of the deleted record exactly as it was', () => {
    const r = seedRecord(db, 'gmail', 'held', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [gmailFile('photo', 5)];
      },
    });
    capture(r);
    const [id] = attachmentIds('gmail_attachments', r.id) as [string];
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=5,digest=? WHERE attachment_id=?",
    ).run(`${r.account_id}/photo.png`, 'd'.repeat(64), id);
    deleteAtSource(r.id);
    expect(
      db.prepare('SELECT state,relative_path,digest FROM gmail_attachment_downloads WHERE attachment_id=?').get(id),
    ).toEqual({ state: 'downloaded', relative_path: `${r.account_id}/photo.png`, digest: 'd'.repeat(64) });
    expect(db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });
  });
});

const getSourceConnectionGeneration = (accountId: string): number =>
  (db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(accountId) as { generation: number })
    .generation;

describe('attachment ownership by version', () => {
  function downloadedPhoto(): { record: SourceRecord; attachment: string; path: string; v1: string } {
    const record = seedRecord(db, 'gmail', 'photo', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [gmailFile('photo', 5)];
      },
    });
    const [attachment] = attachmentIds('gmail_attachments', record.id) as [string];
    const path = `${record.account_id}/photo.png`;
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=5,digest=? WHERE attachment_id=?",
    ).run(path, 'a'.repeat(64), attachment);
    db.prepare(
      "INSERT INTO source_file_names(source,account_id,attachment_id,fingerprint,basename,name_key,minute,token,device,inode) SELECT 'gmail',?,?,fingerprint,'photo.png','photo.png','202610181200','token',1,2 FROM gmail_attachments WHERE id=?",
    ).run(record.account_id, attachment, attachment);
    return { record, attachment, path, v1: capture(record) };
  }

  it('keeps a replaced attachment’s published copy owned by the version that held it, never substituted', () => {
    const { record, attachment, path, v1 } = downloadedPhoto();
    const oldFingerprint = (
      db.prepare('SELECT fingerprint FROM gmail_attachments WHERE id=?').get(attachment) as {
        fingerprint: string;
      }
    ).fingerprint;
    const next = rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [gmailFile('photo', 9)];
    });
    expect(getCurrentSourceVersion(db, record.id)?.versionId).not.toBe(v1);
    // The old copy is never queued for removal: the older version still owns it, with its exact bytes' digest.
    expect(db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });
    expect(
      db
        .prepare(
          'SELECT version_id,record_id,source,attachment_id,fingerprint,relative_path,byte_count,digest FROM source_version_attachment_copies',
        )
        .all(),
    ).toEqual([
      {
        version_id: v1,
        record_id: record.id,
        source: 'gmail',
        attachment_id: attachment,
        fingerprint: oldFingerprint,
        relative_path: path,
        byte_count: 5,
        digest: 'a'.repeat(64),
      },
    ]);
    // The current reader shows the replacement as not yet held: the old bytes never stand in for the new ones.
    const read = readContentMedia(db, next.id)!;
    expect(read.files).toEqual([
      expect.objectContaining({ id: attachment, state: 'pending', relativePath: null, bytes: null, digest: null }),
    ]);
  });

  it('a dropped attachment’s copy stays owned too, and a record with no retained version removes it as before', () => {
    const { record, path } = downloadedPhoto();
    rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [];
    });
    expect(db.prepare('SELECT relative_path FROM source_version_attachment_copies').all()).toEqual([
      { relative_path: path },
    ]);
    expect(db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });

    const legacy = seedRecord(db, 'gmail', 'legacy', {
      accountId: record.account_id,
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [gmailFile('old', 5)];
      },
    });
    const [old] = attachmentIds('gmail_attachments', legacy.id) as [string];
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',relative_path=?,byte_count=5,digest=? WHERE attachment_id=?",
    ).run(`${legacy.account_id}/old.png`, 'b'.repeat(64), old);
    db.transaction(() => {
      const repo = RETRIEVAL_REPOSITORIES.gmail;
      const payload = structuredClone(repo.readStored(db, legacy)!.payload);
      if (payload.source === 'gmail') payload.attachments = [gmailFile('old', 6)];
      repo.write(db, legacy, { payload, normalized: normalizeContent(payload) });
    })();
    expect(db.prepare('SELECT relative_path FROM gmail_file_cleanup').all()).toEqual([
      { relative_path: `${legacy.account_id}/old.png` },
    ]);
  });

  it('local purge journals every version-owned copy with a receipt and keeps the job pending until it is gone', () => {
    const { record, attachment, path } = downloadedPhoto();
    rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [];
    });
    const preview = previewRecordDeletion(db, record.id)!;
    expect(preview.ownedFileCount).toBe(1);
    const job = acceptRecordDeletion(db, preview, 10);
    expect(runRecordPurgePages(db, job.id)).toMatchObject({ status: 'pending', errorCode: 'file-cleanup-pending' });
    expect(db.prepare('SELECT count(*) n FROM source_version_attachment_copies').get()).toEqual({ n: 0 });
    const queued = db.prepare('SELECT id,relative_path FROM gmail_file_cleanup').all() as Array<{
      id: string;
      relative_path: string;
    }>;
    expect(queued.map((q) => q.relative_path)).toEqual([path]);
    const receipts = db
      .prepare('SELECT owner,item_id,state FROM source_record_purge_receipts WHERE purge_id=? ORDER BY owner')
      .all(job.id);
    expect(receipts).toEqual([
      { owner: 'files:gmail', item_id: queued[0]!.id, state: 'pending' },
      { owner: 'names:gmail', item_id: attachment, state: 'pending' },
    ]);
    // The source's own file owner removes the copy (the journal row goes); then the job completes.
    db.prepare('DELETE FROM gmail_file_cleanup').run();
    expect(runRecordPurgePages(db, job.id)).toMatchObject({ status: 'complete' });
    expect(db.prepare('SELECT count(*) n FROM source_file_names WHERE attachment_id=?').get(attachment)).toEqual({
      n: 0,
    });
  });

  it('account Delete journals every version-owned copy of the account before its versions go', () => {
    const { record, path } = downloadedPhoto();
    rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [];
    });
    db.prepare("UPDATE source_connections SET phase='deleting',enabled=0 WHERE account_id=?").run(record.account_id);
    removeSourceRecords(db, 'gmail', record.account_id);
    expect(db.prepare('SELECT count(*) n FROM source_version_attachment_copies').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM source_record_versions').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT relative_path FROM gmail_file_cleanup').all()).toEqual([{ relative_path: path }]);
  });

  it('A→B→A: the returning bytes adopt the copy the older version kept, under its first name', () => {
    const { record, attachment, path } = downloadedPhoto();
    const b = rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [gmailFile('photo', 9)];
    });
    rewrite(b, (p) => {
      if (p.source === 'gmail') p.attachments = [gmailFile('photo', 5)];
    });
    expect(
      db
        .prepare('SELECT state,relative_path,byte_count,digest FROM gmail_attachment_downloads WHERE attachment_id=?')
        .get(attachment),
    ).toEqual({ state: 'downloaded', relative_path: path, byte_count: 5, digest: 'a'.repeat(64) });
    expect(db.prepare('SELECT count(*) n FROM source_version_attachment_copies').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });
  });

  it('drop then return: the returning attachment adopts the kept copy instead of downloading it under a second name', () => {
    const { record, attachment, path } = downloadedPhoto();
    const dropped = rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [];
    });
    rewrite(dropped, (p) => {
      if (p.source === 'gmail') p.attachments = [gmailFile('photo', 5)];
    });
    expect(
      db.prepare('SELECT state,relative_path FROM gmail_attachment_downloads WHERE attachment_id=?').get(attachment),
    ).toEqual({ state: 'downloaded', relative_path: path });
    expect(db.prepare('SELECT count(*) n FROM source_version_attachment_copies').get()).toEqual({ n: 0 });
  });

  it('a returning job that is not waiting (its original is unavailable) adopts nothing, and the version keeps its copy', () => {
    const { record, attachment, path } = downloadedPhoto();
    const fingerprint = db
      .prepare('SELECT fingerprint FROM gmail_attachments WHERE id=?')
      .pluck()
      .get(attachment) as string;
    rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [gmailFile('photo', 9)];
    });
    db.prepare("UPDATE gmail_attachment_downloads SET fingerprint=?,state='failed' WHERE attachment_id=?").run(
      fingerprint,
      attachment,
    );
    db.transaction(() => adoptRetainedAttachmentCopy(db, 'gmail', attachment, fingerprint, 5))();
    expect(db.prepare('SELECT relative_path FROM source_version_attachment_copies').all()).toEqual([
      { relative_path: path },
    ]);
    expect(
      db.prepare('SELECT state,relative_path FROM gmail_attachment_downloads WHERE attachment_id=?').get(attachment),
    ).toEqual({ state: 'failed', relative_path: null });
  });

  it('a copy whose version-owned row already exists elsewhere is not left without an owner', () => {
    const { record, attachment, path } = downloadedPhoto();
    const fingerprint = db
      .prepare('SELECT fingerprint FROM gmail_attachments WHERE id=?')
      .pluck()
      .get(attachment) as string;
    const version = getCurrentSourceVersion(db, record.id)!.versionId;
    // A stale owner row for the same attachment and bytes, at another path.
    db.prepare(
      `INSERT INTO source_version_attachment_copies(version_id,record_id,source,account_id,attachment_id,fingerprint,relative_path,byte_count,digest,retained_at)
       VALUES(?,?,'gmail',?,?,?,?,5,?,1)`,
    ).run(
      version,
      record.id,
      record.account_id,
      attachment,
      fingerprint,
      `${record.account_id}/other.png`,
      'a'.repeat(64),
    );
    expect(db.transaction(() => retainReplacedAttachmentCopy(db, 'gmail', record.id, attachment, 5))()).toBe(false);
    rewrite(record, (p) => {
      if (p.source === 'gmail') p.attachments = [gmailFile('photo', 9)];
    });
    // The job's own copy has no owner row, so the source's journal removes it; the stale row keeps its own path.
    expect(db.prepare('SELECT relative_path FROM gmail_file_cleanup').all()).toEqual([{ relative_path: path }]);
    expect(db.prepare('SELECT relative_path FROM source_version_attachment_copies').all()).toEqual([
      { relative_path: `${record.account_id}/other.png` },
    ]);
    // The same row at the same path is already owned: retained, never journaled.
    db.prepare('UPDATE source_version_attachment_copies SET relative_path=?').run(path);
    db.prepare(
      "UPDATE gmail_attachment_downloads SET fingerprint=?,state='downloaded',relative_path=?,byte_count=5,digest=? WHERE attachment_id=?",
    ).run(fingerprint, path, 'a'.repeat(64), attachment);
    expect(db.transaction(() => retainReplacedAttachmentCopy(db, 'gmail', record.id, attachment, 5))()).toBe(true);
  });
});

describe('the Delete from Brief preview (section 9)', () => {
  it('counts only copies Brief holds, and a copy that lands after the preview stales its token', () => {
    const record = seedRecord(db, 'gmail', 'scope', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [gmailFile('later', 5), gmailFile('gone', 6)];
      },
    });
    capture(record);
    const [later, gone] = attachmentIds('gmail_attachments', record.id) as [string, string];
    // A transfer reserved names for both (the durable reservation precedes any bytes), and one is mid-transfer.
    for (const [attachment, name] of [
      [later, 'later.png'],
      [gone, 'gone.png'],
    ] as const)
      db.prepare(
        "INSERT INTO source_file_names(source,account_id,attachment_id,fingerprint,basename,name_key,minute,token,device,inode) SELECT 'gmail',?,?,fingerprint,?,?,'202610181200',?,1,2 FROM gmail_attachments WHERE id=?",
      ).run(record.account_id, attachment, name, name, `${record.account_id}/.brief-transfer-${name}.tmp`, attachment);
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloading',phase='writing',temp_path=?,relative_path=? WHERE attachment_id=?",
    ).run(`${record.account_id}/.brief-transfer-later.png.tmp`, `${record.account_id}/later.png`, later);
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='failed',error_code='gmail-offline' WHERE attachment_id=?",
    ).run(gone);

    const before = previewRecordDeletion(db, record.id)!;
    // Reservations, staging files and a path a transfer has not published are not copies Brief holds.
    expect(before.ownedFileCount).toBe(0);
    expect(before).toMatchObject({ source: 'gmail', versionCount: 1, evidenceCount: 0 });

    // The download finishes between the preview and the confirmation.
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',temp_path=NULL,byte_count=5,digest=? WHERE attachment_id=?",
    ).run('a'.repeat(64), later);
    const after = previewRecordDeletion(db, record.id)!;
    expect(after.ownedFileCount).toBe(1);
    expect(after.token).not.toBe(before.token);
    expect(() => acceptRecordDeletion(db, before, 10)).toThrow('stale-delete-preview');
    expect(acceptRecordDeletion(db, after, 10).recordId).toBe(record.id);
  });

  it('counts retained versions apart from Ask evidence held as its own version', () => {
    const record = seedRecord(db, 'gmail', 'evidence');
    capture(record);
    db.prepare(
      `INSERT INTO source_record_versions(id,record_id,account_id,source,native_key,seq,source_revision,provenance,codec_version,content_digest,value_json,captured_at)
       VALUES('ev-1',?,?,'gmail',NULL,2,?,'sent-evidence',1,'d',NULL,5)`,
    ).run(record.id, record.account_id, record.revision);
    const preview = previewRecordDeletion(db, record.id)!;
    expect(preview).toMatchObject({ versionCount: 1, evidenceCount: 1 });
    expect(preview.accountLabel).toEqual(expect.any(String));
  });
});

describe('a record restored at its source', () => {
  it('acquires its cancelled files again after the source delivers it back, and reports and counts them', () => {
    const f = createRetentionFixture('gmail');
    try {
      f.deliver('m', 'hello');
      const withFile = { ...f.payload('m'), attachments: [gmailFile('photo', 5)] } as SourcePayload;
      f.send([{ type: 'upsert', payload: withFile }]);
      const id = f.recordId('m');
      const [attachment] = f.db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').pluck().all(id) as [
        string,
      ];
      f.proveDeletion('m');
      expect(
        f.db.prepare('SELECT state,error_code FROM gmail_attachment_downloads WHERE attachment_id=?').get(attachment),
      ).toEqual({
        state: 'cancelled',
        error_code: 'source-deleted',
      });
      // The source delivers it again (a valid reappearance for Gmail): Brief acquires its file again.
      f.send([{ type: 'upsert', payload: withFile }]);
      expect(f.status(id)?.state).toBe('current');
      expect(
        f.db.prepare('SELECT state,error_code FROM gmail_attachment_downloads WHERE attachment_id=?').get(attachment),
      ).toEqual({
        state: 'pending',
        error_code: null,
      });
      expect(gmailFileEngine.pending(f.db, f.accountId)?.id).toBe(attachment);
      expect(readAttachmentFacts(f.db, 'gmail', id).attachments.map((a) => a.availability)).toEqual(['not-downloaded']);
      expect(listSourceSyncSnapshots(f.db, 0, f.accountId)[0]).toMatchObject({ filePending: 1 });
    } finally {
      f.close();
    }
  });
});

describe('the WhatsApp and Slack download queues', () => {
  it.each(['whatsapp', 'slack'] as const)('never pick a %s file of a record that acquires nothing more', (source) => {
    const r = seedRecord(db, source, 'retired', {
      edit: (p) => {
        if (p.source === 'whatsapp')
          p.attachments = [
            {
              key: 'f',
              mediaType: 'image',
              mimeType: 'image/png',
              filename: 'f.png',
              size: 1,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
        if (p.source === 'slack' && p.type === 'message')
          p.attachments = [
            {
              key: 'F1',
              name: 'f.png',
              title: null,
              mimeType: 'image/png',
              size: 1,
              mode: 'hosted',
              downloadable: true,
              externalUrl: null,
            },
          ];
        if ('timestamp' in p) (p as { timestamp: number | null }).timestamp = 1_000;
      },
    });
    const table = source === 'whatsapp' ? 'whatsapp_attachment_downloads' : 'slack_attachment_downloads';
    db.prepare(`UPDATE ${table} SET state='pending',requested_at=1`).run();
    const pick = () =>
      source === 'whatsapp' ? pendingWhatsappFile(db, r.account_id, 2_000) : pendingSlackFile(db, r.account_id, 2_000);
    expect(pick()).toBeDefined();
    capture(r);
    // A stray waiting row of a record retained Deleted at source (one an older build wrote).
    db.prepare(
      "UPDATE source_record_lifecycle SET state='deleted-at-source',epoch=epoch+1,deletion_reason='source-deleted',observed_at=1 WHERE record_id=?",
    ).run(r.id);
    expect(pick()).toBeUndefined();
    void fixturePayload;
  });
});
