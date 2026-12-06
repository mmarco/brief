import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from './index';
import { seedRecord } from './rag/testing';
import { readContentMedia, currentMediaFile, currentMediaRecord } from './contentMedia';
import { readConsistently } from '../main/workers/reader-protocol';
import { getSourceRecord } from './source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './source/sourceRetrieval';
import { captureSourceVersion, getCurrentSourceVersion } from './source/sourceVersions';
import { retainSourceDeletedRecords } from './source/sourceRepositoryHelpers';
import { acceptRecordDeletion, previewRecordDeletion } from './source/sourceRecordPurge';
import { getSourceLifecycle } from './source/sourceLifecycle';
import { createRetentionFixture } from '../index/testing/retainedSourceFixture';
import type { SourcePayload } from '../source/contract';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it.each(['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack'] as const)(
  'reads %s media without bodies or indexing, scoped to its account',
  (source) => {
    const r = seedRecord(db, source, 'media', {
      edit: (p) => {
        if (p.source === 'gmail' || p.source === 'apple-mail')
          p.attachments = [
            {
              partKey: 'body',
              attachmentId: 'body',
              filename: '',
              mimeType: 'text/html',
              disposition: null,
              contentId: null,
              size: 1,
              bodyFormat: 'html',
              charset: null,
              inlineData: 'PRIVATE',
            },
            {
              partKey: 'photo',
              attachmentId: 'photo',
              filename: 'photo.png',
              mimeType: 'image/png',
              disposition: 'attachment',
              contentId: null,
              size: 1,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
        if (p.source === 'imessage')
          p.attachments = [
            {
              key: 'photo',
              filename: '/private/original.png',
              transferName: 'photo.png',
              uti: 'public.png',
              mimeType: null,
              size: 1,
              sticker: false,
              originalPath: '/private/original.png',
              missing: false,
            },
          ];
        if (p.source === 'whatsapp')
          p.attachments = [
            {
              key: 'photo',
              mediaType: 'image',
              mimeType: 'image/png',
              filename: 'photo.png',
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
              name: 'photo.png',
              title: null,
              mimeType: 'image/png',
              size: 1,
              mode: 'hosted',
              downloadable: true,
              externalUrl: null,
            },
          ];
      },
    });
    const read = readConsistently(db, () => readContentMedia(db, r.id))!;
    expect(read.files).toHaveLength(1);
    expect(read).toMatchObject({ source, recordId: r.id, accountId: r.account_id, revision: 1 });
    expect(JSON.stringify(read)).not.toContain('PRIVATE');
    expect(currentMediaFile(db, read, read.files[0]!.id)).toEqual(read.files[0]);
    expect(currentMediaFile(db, read, 'f'.repeat(64))).toBeUndefined();
    db.prepare('UPDATE source_connections SET enabled=0,generation=generation+1 WHERE account_id=?').run(r.account_id);
    expect(readContentMedia(db, r.id)).not.toBeNull();
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(r.account_id);
    expect(readContentMedia(db, r.id)).toBeNull();
  },
);
it('refuses Notes, unknown paths, removed records and WhatsApp tombstones', () => {
  const n = seedRecord(db, 'apple-notes', 'note');
  expect(readContentMedia(db, n.id)).toBeNull();
  expect(readContentMedia(db, '/private/file.png')).toBeNull();
  const w = seedRecord(db, 'whatsapp', 'deleted');
  db.prepare("UPDATE whatsapp_messages SET deleted_at=1,deletion_reason='sender-deleted' WHERE record_id=?").run(w.id);
  expect(readContentMedia(db, w.id)).toBeNull();
  const g = seedRecord(db, 'gmail', 'removed');
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(g.id);
  expect(readContentMedia(db, g.id)).toBeNull();
});
// Value: protects=Outlook media on the same terms as Gmail (add-microsoft-outlook-mail 10.3): a file attachment and an attached email are media, a cloud link never is, and a message outside the held folders has none; fails_when=outlook-mail is missing from CONTENT_MEDIA_SOURCES, the query lists the link, or a Junk message still yields media; why_new=Outlook had no media read; seam=none
it('reads Outlook file and attached-email media, never a cloud link, and none for a message outside the held folders', () => {
  const attachment = (attachmentId: string, kind: 'file' | 'item' | 'reference', mimeType: string) => ({
    attachmentId,
    kind,
    filename: attachmentId,
    mimeType,
    size: 1,
    isInline: false,
    contentId: null,
    link: kind === 'reference' ? 'https://contoso.sharepoint.com/plan' : null,
  });
  const r = seedRecord(db, 'outlook-mail', 'media', {
    edit: (p) => {
      if (p.source === 'outlook-mail')
        p.attachments = [
          attachment('photo.png', 'file', 'image/png'),
          attachment('Forwarded.eml', 'item', 'message/rfc822'),
          attachment('Plan', 'reference', 'application/octet-stream'),
        ];
    },
  });
  const read = readConsistently(db, () => readContentMedia(db, r.id))!;
  expect(read).toMatchObject({ source: 'outlook-mail', recordId: r.id, accountId: r.account_id, revision: 1 });
  expect(read.files.map((f) => [f.filename, f.mime, f.state])).toEqual([
    ['Forwarded.eml', 'message/rfc822', 'pending'],
    ['photo.png', 'image/png', 'pending'],
  ]);
  const link = db.prepare("SELECT id FROM outlook_mail_attachments WHERE kind='reference'").pluck().get() as string;
  expect(currentMediaFile(db, read, link)).toBeUndefined();
  expect(currentMediaFile(db, read, read.files[1]!.id)).toEqual(read.files[1]);
  db.prepare('UPDATE outlook_mail_messages SET held=0 WHERE record_id=?').run(r.id);
  expect(readContentMedia(db, r.id)).toBeNull();
});

describe('retained Deleted at source records (retain-deleted-source-records)', () => {
  const photo = {
    partKey: 'photo',
    attachmentId: 'photo',
    filename: 'photo.png',
    mimeType: 'image/png',
    disposition: 'attachment',
    contentId: null,
    size: 1,
    bodyFormat: null,
    charset: null,
    inlineData: null,
  };
  it('reads a source-deleted Gmail message’s held media for its retained detail only, bound to its version and epoch', () => {
    const r = seedRecord(db, 'gmail', 'deleted', {
      edit: (p) => {
        if (p.source === 'gmail') p.attachments = [photo];
      },
    });
    const id = db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').pluck().get(r.id) as string;
    db.prepare(
      "UPDATE gmail_attachment_downloads SET state='downloaded',relative_path=?,byte_count=1,digest=? WHERE attachment_id=?",
    ).run(`${r.account_id}/photo.png`, 'a'.repeat(64), id);
    db.transaction(() => captureSourceVersion(db, r, RETRIEVAL_REPOSITORIES.gmail.readStored(db, r)!, 1))();
    const live = readContentMedia(db, r.id)!;
    expect(live).toMatchObject({ deletedAtSource: false, epoch: 0 });
    db.transaction(() =>
      retainSourceDeletedRecords(db, RETRIEVAL_REPOSITORIES.gmail, [getSourceRecord(db, r.id)!], 0, {
        reason: 'gmail-deleted',
        sourceDeletedAt: null,
        observedAt: 2,
      }),
    )();
    const read = readContentMedia(db, r.id)!;
    expect(read).toMatchObject({
      recordId: r.id,
      deletedAtSource: true,
      epoch: getSourceLifecycle(db, r.id)!.epoch,
      versionId: getCurrentSourceVersion(db, r.id)!.versionId,
      revision: 2,
    });
    expect(read.files).toEqual([expect.objectContaining({ id, state: 'downloaded', digest: 'a'.repeat(64) })]);
    // Every other reader keeps current-record semantics: only the retained detail owner asks for retained records.
    expect(currentMediaRecord(db, r.id)).toBeNull();
    expect(currentMediaRecord(db, r.id, { retained: true })).toMatchObject({ deletedAtSource: true });
    // Delete from Brief denies it at acceptance, before any purge page.
    acceptRecordDeletion(db, previewRecordDeletion(db, r.id)!, 3);
    expect(readContentMedia(db, r.id)).toBeNull();
    expect(currentMediaRecord(db, r.id, { retained: true })).toBeNull();
  });

  it('a WhatsApp tombstone keeps its downloaded copy for the retained detail; one Brief does not retain lists nothing', () => {
    const f = createRetentionFixture('whatsapp');
    try {
      f.deliver('m', 'hello');
      const attachment = (key: string) => ({
        key,
        mediaType: 'image',
        mimeType: 'image/png',
        filename: `${key}.png`,
        size: 1,
        caption: null,
        downloadable: true,
        unavailableAt: null,
      });
      f.send([
        {
          type: 'upsert',
          payload: { ...f.payload('m'), attachments: [attachment('held'), attachment('waiting')] } as SourcePayload,
        },
      ]);
      const recordId = f.recordId('m');
      const [held] = f.db
        .prepare('SELECT id FROM whatsapp_attachments WHERE record_id=? ORDER BY ordinal')
        .pluck()
        .all(recordId) as [string];
      f.db
        .prepare(
          "UPDATE whatsapp_attachment_downloads SET state='downloaded',relative_path=?,byte_count=1,digest=? WHERE attachment_id=?",
        )
        .run(`${f.accountId}/held.png`, 'b'.repeat(64), held);
      f.proveDeletion('m');
      const read = readContentMedia(f.db, recordId)!;
      expect(read).toMatchObject({ deletedAtSource: true });
      expect(read.files.map((x) => [x.id, x.state])).toEqual([[held, 'downloaded']]);
      expect(currentMediaRecord(f.db, recordId)).toBeNull();
      expect(currentMediaFile(f.db, read, held)).toMatchObject({ state: 'downloaded' });
      // The same tombstone with no retained version (acquired before versions existed) is not retained history.
      f.db.prepare('UPDATE source_record_lifecycle SET current_version_id=NULL WHERE record_id=?').run(recordId);
      expect(readContentMedia(f.db, recordId)).toBeNull();
      expect(currentMediaFile(f.db, read, held)).toBeUndefined();
    } finally {
      f.close();
    }
  });
});
