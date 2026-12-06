import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { setAccountKind, setAccountMode } from '../accountMode';
import { retainSourceDeletion } from '../source/sourceLifecycle';
import { captureSourceVersion } from '../source/sourceVersions';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import {
  inspectKnowledge,
  inspectKnowledgeFile,
  knowledgeSources,
  knowledgeAttachmentDetail,
  knowledgeOriginVersion,
  listKnowledge,
  resolveKnowledgeAttachment,
} from './knowledgeReads';
import { setSourceEnabled } from '../source/sourceAccounts';
import { setKnowledgeStar } from './knowledgeStorage';
import type { GmailAttachment } from '../../source/payloads/gmail';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const file: GmailAttachment = {
  partKey: '1',
  attachmentId: 'provider-file',
  filename: 'Roadmap.pdf',
  mimeType: 'application/pdf',
  disposition: 'attachment',
  contentId: null,
  size: 1024,
  bodyFormat: null,
  charset: null,
  inlineData: null,
};
const seedMail = (id: string) =>
  seedRecord(db, 'gmail', id, {
    edit: (p) => {
      if (p.source === 'gmail')
        p.attachments = [
          file,
          {
            ...file,
            partKey: '2',
            filename: 'logo.png',
            mimeType: 'image/png',
            contentId: 'logo',
            disposition: 'inline',
          },
        ];
    },
  });
const recent = { view: 'all', sort: 'recent' } as const;

describe('Knowledge reads', () => {
  it('reports pending and ready file facts for the exact attachment and rejects another account', () => {
    const first = seedMail('first-copy');
    db.prepare(
      "UPDATE gmail_messages SET title='Review the revised map', normalized_body='Platform 2 is closed.' WHERE record_id=?",
    ).run(first.id);
    const other = seedRecord(db, 'gmail', 'other-copy', {
      accountKey: 'other@example.test',
      edit: (payload) => {
        if (payload.source === 'gmail') payload.attachments = [file];
      },
    });
    const key = listKnowledge(db, recent).rows.find(
      (row) => row.key.kind === 'attachment' && row.key.recordId === first.id,
    )?.key;
    if (key?.kind !== 'attachment') throw new Error('Fixture attachment missing');
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(first.account_id);
    expect(inspectKnowledgeFile(db, key)).toMatchObject({
      row: { title: 'Roadmap.pdf', heading: 'Review the revised map', key },
      origin: { excerpt: 'Platform 2 is closed.' },
      mime: 'application/pdf',
      state: 'pending',
      pdf: false,
      actions: ['cancel'],
    });
    expect(inspectKnowledgeFile(db, { ...key, recordId: other.id })).toBeNull();
    db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded',byte_count=1024 WHERE attachment_id=?").run(
      key.attachmentId,
    );
    expect(inspectKnowledgeFile(db, key)).toMatchObject({
      state: 'downloaded',
      pdf: true,
      actions: ['open-pdf', 'reveal', 'save'],
      origin: { subject: expect.any(String) },
    });
    setAccountKind(db, first.account_id, 'work');
    setAccountMode(db, 'personal');
    expect(inspectKnowledgeFile(db, key)).toBeNull();
  });
  it('lists each real attachment separately, excludes inline images, and pages mixed sources', () => {
    seedMail('first');
    seedMail('second');
    seedRecord(db, 'apple-notes', 'note');
    seedRecord(db, 'google-drive', 'file');
    const page = listKnowledge(db, { ...recent, limit: 2 });
    expect(page.total).toBe(4);
    expect(page.rows).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    const second = listKnowledge(db, { ...recent, limit: 2, cursor: page.nextCursor! });
    expect(new Set([...page.rows, ...second.rows].map((r) => JSON.stringify(r.key))).size).toBe(4);
    const attachments = listKnowledge(db, { ...recent, view: 'attachments', fileType: 'document' });
    expect(attachments.rows.map((r) => r.title)).toEqual(['Roadmap.pdf', 'Roadmap.pdf']);
    expect(() => listKnowledge(db, { ...recent, sort: 'oldest', cursor: page.nextCursor! })).toThrow('invalid-cursor');
  });

  it('offers Download for an unknown-size PDF with MIME data and a Content-ID', () => {
    const mail = seedMail('mime-file');
    setSourceEnabled(db, mail.account_id, true);
    db.prepare(
      "UPDATE gmail_attachments SET inline_data='AQ',declared_size=NULL,content_id='invoice' WHERE part_key='1'",
    ).run();
    const key = listKnowledge(db, { ...recent, view: 'attachments' }).rows[0]?.key;
    if (key?.kind !== 'attachment') throw new Error('Test attachment missing');
    expect(inspectKnowledgeFile(db, key)).toMatchObject({
      state: 'on-demand',
      row: { availability: 'online' },
      actions: ['download'],
    });
  });

  it('distinguishes generic filenames and falls back to the sender for an uncaptioned file', () => {
    const first = seedMail('first-caption');
    const second = seedMail('second-caption');
    db.prepare("UPDATE gmail_attachments SET filename='image.png',mime_type='image/png' WHERE part_key='1'").run();
    const setBody = db.prepare(
      "UPDATE gmail_messages SET title=NULL, normalized_status='ok',normalized_body=? WHERE record_id=?",
    );
    setBody.run('First entrance', first.id);
    setBody.run('Second entrance', second.id);
    expect(
      listKnowledge(db, recent)
        .rows.map((row) => row.heading)
        .sort(),
    ).toEqual(['First entrance', 'Second entrance']);
    expect(listKnowledge(db, { ...recent, q: 'Second entrance' }).rows.map((row) => row.heading)).toEqual([
      'Second entrance',
    ]);
    setBody.run('', first.id);
    const row = listKnowledge(db, recent).rows.find(
      (row) => row.key.kind === 'attachment' && row.key.recordId === first.id,
    )!;
    expect(row.heading).toBe(row.from ? `Photo from ${row.from}` : 'Photo');
    expect(row.title).toBe('image.png');
  });

  it('keeps Apple Notes account identity out of Knowledge rows', () => {
    const note = seedRecord(db, 'apple-notes', 'private-note', { accountKey: '["opaque-note-account"]' });
    const row = listKnowledge(db, recent).rows.find(
      (item) => item.key.kind === 'note' && item.key.recordId === note.id,
    );
    expect(row).toMatchObject({ source: 'apple-notes', accountId: note.account_id, accountLabel: null });
    expect(knowledgeSources(db).find((source) => source.accountId === note.account_id)?.label).toBe('Apple Notes');
    db.prepare('UPDATE source_accounts SET label=? WHERE id=?').run('Personal iCloud', note.account_id);
    expect(knowledgeSources(db).find((source) => source.accountId === note.account_id)?.label).toBe('Personal iCloud');
  });

  it('narrows rows and direct reads when an account leaves the selected mode', () => {
    const mail = seedMail('work');
    const note = seedRecord(db, 'apple-notes', 'personal');
    setAccountKind(db, mail.account_id, 'work');
    const original = listKnowledge(db, { ...recent, limit: 1 });
    setAccountMode(db, 'work');
    expect(listKnowledge(db, recent).total).toBe(1);
    expect(inspectKnowledge(db, { kind: 'note', recordId: note.id })).toBeNull();
    expect(() => listKnowledge(db, { ...recent, cursor: original.nextCursor! })).toThrow('invalid-cursor');
  });

  it('finds indexed note text and safe attachment names using local data', async () => {
    seedMail('mail');
    seedRecord(db, 'apple-notes', 'note', {
      edit: (p) => {
        if (p.source === 'apple-notes') p.body = 'specialized heliotrope notes';
      },
    });
    await indexAll(db);
    expect(listKnowledge(db, { ...recent, q: 'heliotrope' }).rows[0]?.key.kind).toBe('note');
    expect(listKnowledge(db, { ...recent, q: 'roadmap' }).rows[0]?.key.kind).toBe('attachment');
  });

  it('rejects attaching one stored attachment id to a different message', () => {
    const mail = seedMail('older');
    const other = seedMail('newer');
    const row = listKnowledge(db, { ...recent, view: 'attachments' }).rows.find(
      (r) => r.key.kind === 'attachment' && r.key.recordId === mail.id,
    );
    if (!row || row.key.kind !== 'attachment') throw new Error('Test attachment missing');
    expect(resolveKnowledgeAttachment(db, { ...row.key, recordId: other.id })).toBeNull();
    expect(resolveKnowledgeAttachment(db, row.key)?.recordId).toBe(mail.id);
  });

  it('opens the earlier owner in its own held thread and fences replaced origins', () => {
    const seedThread = (id: string, timestamp: number, accountKey: string, withFile = false, revision = 1) =>
      seedRecord(db, 'gmail', id, {
        accountKey,
        revision,
        edit: (p) => {
          if (p.source !== 'gmail') return;
          p.threadId = 'shared-native-thread';
          p.timestamp = timestamp;
          p.attachments = withFile ? [file] : [];
        },
      });
    const older = seedThread('early', 100, 'first', true);
    const later = seedThread('later', 200, 'first');
    const otherAccount = seedThread('other', 300, 'second');
    const key = listKnowledge(db, { ...recent, view: 'attachments' }).rows[0]?.key;
    if (key?.kind !== 'attachment') throw new Error('Test attachment missing');
    const version = knowledgeOriginVersion(db, key);

    expect(resolveKnowledgeAttachment(db, key)).toMatchObject({
      recordId: older.id,
      latestId: later.id,
      nextId: later.id,
      messageCount: 2,
    });
    expect(knowledgeAttachmentDetail(db, key, later.id)).not.toBeNull();
    expect(knowledgeAttachmentDetail(db, key, otherAccount.id)).toBeNull();
    seedThread('early', 100, 'first', false, 2);
    expect(version).not.toBeNull();
    expect(knowledgeOriginVersion(db, key)).toBeNull();
    expect(resolveKnowledgeAttachment(db, key)).toBeNull();
  });

  it('keeps the exact file and retained detail for an isolated Slack reply', () => {
    const reply = seedRecord(db, 'slack', 'held-reply', {
      edit: (payload) => {
        if (payload.source !== 'slack' || payload.type !== 'message') return;
        payload.body = 'Meet me at platform 2.\nUse the east stairs.';
        payload.threadTs = '1700000000.000001';
        payload.ts = '1700000001.000001';
        payload.nativeKey = `message:${payload.conversationId}:${payload.ts}`;
        payload.attachments = [
          {
            key: 'FHELDREPORT',
            name: 'Roadmap.pdf',
            title: 'Roadmap',
            mimeType: 'application/pdf',
            size: 1024,
            mode: 'hosted',
            downloadable: true,
            externalUrl: null,
          },
        ];
      },
    });
    const key = listKnowledge(db, { ...recent, view: 'attachments' }).rows[0]?.key;
    if (key?.kind !== 'attachment') throw new Error('Test attachment missing');
    db.prepare(
      "UPDATE slack_attachment_downloads SET state='downloaded',relative_path='held/Roadmap.pdf' WHERE attachment_id=?",
    ).run(key.attachmentId);
    expect(inspectKnowledgeFile(db, key)).toMatchObject({
      row: { heading: 'Meet me at platform 2.', title: 'Roadmap.pdf' },
      origin: { excerpt: 'Meet me at platform 2.\nUse the east stairs.' },
    });
    expect(resolveKnowledgeAttachment(db, key)).toMatchObject({
      recordId: reply.id,
      latestId: reply.id,
      previousId: null,
      nextId: null,
      messageCount: 1,
    });

    db.transaction(() => {
      captureSourceVersion(db, reply, RETRIEVAL_REPOSITORIES.slack.readStored(db, reply)!, 150);
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(reply.id);
      retainSourceDeletion(db, reply, { reason: 'controlled-proof', observedAt: 200, sourceDeletedAt: 200 });
    })();

    expect(knowledgeOriginVersion(db, key)).not.toBeNull();
    expect(resolveKnowledgeAttachment(db, key)).toBeNull();
    expect(knowledgeAttachmentDetail(db, key, reply.id)).toMatchObject({
      id: reply.id,
      sourceStatus: { state: 'deleted-at-source' },
      attachments: [expect.objectContaining({ id: key.attachmentId })],
    });
    expect(inspectKnowledgeFile(db, key)).toMatchObject({ row: { key, title: 'Roadmap.pdf' }, pdf: true });
  });

  it('rejects old page cursors after a local star changes', () => {
    seedMail('first');
    seedMail('second');
    const {
      rows: [row],
      nextCursor,
    } = listKnowledge(db, { ...recent, limit: 1 });
    if (!row || !nextCursor) throw new Error('Test page missing');
    setKnowledgeStar(db, row.key, true);
    expect(() => listKnowledge(db, { ...recent, cursor: nextCursor })).toThrow('invalid-cursor');
    expect(listKnowledge(db, { ...recent, starred: true }).rows.map((r) => r.key)).toEqual([row.key]);
  });
});
