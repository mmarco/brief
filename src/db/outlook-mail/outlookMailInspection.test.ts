/**
 * Outlook Mail in Content (add-microsoft-outlook-mail task 10.1): summaries, the cursor list and the detail read,
 * straight from the source tables. Nothing here imports the rag index: Content reads without the retrieval worker.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { beginSourceOperation, getSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { inspectContent, inspectionSummaries, listInspectedContent } from '../source/sourceInspection';
import { knowledgeAttachmentSourceSql } from '../source/sourceAttachments';
import type { OutlookMailPayload } from '../../source/payloads/outlook-mail';
import { outlookMailRepository } from './outlookMail';
import { activateOutlookMail, finishOutlookMailImport } from './outlookMailAccounts';
import { applyOutlookFolderTree } from './outlookMailFolders';
import { inspectOutlookMail, listOutlookMailContent, outlookMailSummaries } from './outlookMailInspection';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function account(address: string): string {
  return activateOutlookMail(db, `tenant:${address}`, address, 10).id;
}

function message(key: string, timestamp: number, extra: Partial<OutlookMailPayload> = {}): OutlookMailPayload {
  const base = fixturePayload(key, 'outlook-mail');
  if (base.source !== 'outlook-mail') throw new Error('fixture-source');
  return { ...base, title: `Subject ${key}`, timestamp, receivedAt: timestamp, sentAt: timestamp - 1, ...extra };
}

function ingest(accountId: string, payloads: OutlookMailPayload[]): void {
  const op = beginSourceOperation(db, accountId, 'outlook-mail-v1');
  new SourceIngestion(
    db,
    { 'outlook-mail': outlookMailRepository },
    { limits: { records: 500, bytes: 50_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source: 'outlook-mail',
      accountId,
      streamId: 'outlook-mail-v1',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'page-0',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: payloads.map((payload) => ({ type: 'upsert' as const, payload })),
    },
    'available',
  );
}

/** The stored ID of the message whose fixture key is `key` (its native key). */
const recordId = (key: string): string =>
  (
    db
      .prepare("SELECT id FROM source_records WHERE kind='outlook-mail' AND native_key=?")
      .get(fixturePayload(key, 'outlook-mail').nativeKey) as { id: string }
  ).id;

describe('Outlook Mail Content lists', () => {
  it('lists each account as its own summary named by address, newest first, 50 per page by cursor', () => {
    const personal = account('me@outlook.example');
    const work = account('me@contoso.example');
    ingest(
      personal,
      Array.from({ length: 120 }, (_, i) => message(`p${i}`, 1_000 + i)),
    );
    ingest(work, [message('w0', 5_000), message('w1', 6_000)]);
    finishOutlookMailImport(db, personal, 9_000);

    const summaries = outlookMailSummaries(db);
    expect(summaries.map((s) => [s.label, s.count])).toEqual([
      ['me@contoso.example', 2],
      ['me@outlook.example', 120],
    ]);
    expect(summaries.find((s) => s.accountId === personal)).toMatchObject({
      source: 'outlook-mail',
      enabled: true,
      phase: 'complete',
      lastSuccess: 9_000,
      lowerBound: 10,
    });
    // The dispatcher serves the same summaries.
    expect(inspectionSummaries(db).filter((s) => s.source === 'outlook-mail')).toEqual(summaries);

    const seen: string[] = [];
    let cursor: string | undefined;
    const sizes: number[] = [];
    do {
      const page = listInspectedContent(db, {
        source: 'outlook-mail',
        accountId: personal,
        limit: 50,
        ...(cursor === undefined ? {} : { cursor }),
      });
      sizes.push(page.rows.length);
      seen.push(...page.rows.map((r) => r.id));
      for (const row of page.rows) expect(row).toMatchObject({ source: 'outlook-mail', accountId: personal });
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(sizes).toEqual([50, 50, 20]);
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => recordId(`p${119 - i}`)));
    // Each account lists only its own messages.
    expect(
      listInspectedContent(db, { source: 'outlook-mail', accountId: work, limit: 50 }).rows.map((r) => r.id),
    ).toEqual([recordId('w1'), recordId('w0')]);
  });

  it('neither lists nor counts a message outside the held folders, nor opens it', () => {
    const id = account('me@outlook.example');
    ingest(id, [
      message('kept', 2_000),
      message('junk', 3_000, { folder: { id: 'f-junk', role: 'junkemail', name: 'Junk Email', held: false } }),
    ]);
    const rows = listOutlookMailContent(db, { source: 'outlook-mail', accountId: id, limit: 50 }).rows;
    expect(rows.map((r) => r.id)).toEqual([recordId('kept')]);
    expect(outlookMailSummaries(db)[0]!.count).toBe(1);
    expect(inspectContent(db, recordId('junk'))).toBeNull();
    expect(inspectContent(db, recordId('kept'))).not.toBeNull();
  });

  it('hides an account pending deletion and keeps a disconnected-retained one listed', () => {
    const deleting = account('gone@outlook.example');
    const retained = account('kept@outlook.example');
    ingest(deleting, [message('d0', 1_000)]);
    ingest(retained, [message('r0', 1_000)]);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(deleting);
    setSourceEnabled(db, retained, false);

    expect(listInspectedContent(db, { source: 'outlook-mail', accountId: deleting, limit: 50 })).toEqual({
      rows: [],
      nextCursor: null,
    });
    expect(inspectContent(db, recordId('d0'))).toBeNull();
    const summaries = outlookMailSummaries(db);
    expect(summaries.find((s) => s.accountId === deleting)).toMatchObject({ phase: 'cleanup-pending', count: 0 });

    expect(summaries.find((s) => s.accountId === retained)).toMatchObject({ enabled: false, count: 1 });
    expect(
      listInspectedContent(db, { source: 'outlook-mail', accountId: retained, limit: 50 }).rows.map((r) => r.id),
    ).toEqual([recordId('r0')]);
    expect(inspectContent(db, recordId('r0'))).toMatchObject({ source: 'outlook-mail', enabled: false });
  });

  it('reports a not-imported entry when no Outlook account exists', () => {
    expect(outlookMailSummaries(db)).toEqual([
      expect.objectContaining({ source: 'outlook-mail', accountId: null, count: 0, enabled: false }),
    ]);
  });
});

describe('Outlook Mail coverage', () => {
  it('counts the files of held messages only: a message moved to Junk Email adds none', () => {
    const id = account('me@outlook.example');
    const pdf = (attachmentId: string) => ({
      attachmentId,
      kind: 'file' as const,
      filename: `${attachmentId}.pdf`,
      mimeType: 'application/pdf',
      size: 10,
      isInline: false,
      contentId: null,
      link: null,
    });
    ingest(id, [
      message('kept', 2_000, { attachments: [pdf('kept-file')] }),
      message('moved', 3_000, {
        folder: { id: 'f-junk', role: 'junkemail', name: 'Junk Email', held: false },
        attachments: [pdf('moved-failed'), pdf('moved-stored'), pdf('moved-pending')],
      }),
    ]);
    const setState = (key: string, state: string) =>
      db
        .prepare(
          'UPDATE outlook_mail_attachment_downloads SET state=? WHERE attachment_id=(SELECT id FROM outlook_mail_attachments WHERE attachment_key=?)',
        )
        .run(state, key);
    setState('moved-failed', 'failed');
    setState('moved-stored', 'downloaded');
    expect(outlookMailSummaries(db)[0]).toMatchObject({
      count: 1,
      pendingAttachments: 1,
      failedAttachments: 0,
      storedAttachments: 0,
    });
  });
  // Value: protects=coverage reports held folders (spec: messages, held folders, window, last check and file states separately); fails_when=the summary has no held folders, counts a folder Brief does not hold, or shows them for an account pending deletion; why_new=held folders were not in the summary; seam=none
  it('reports the held folders, counted and named, apart from messages, window, last check and files', () => {
    const id = account('me@outlook.example');
    applyOutlookFolderTree(db, id, [
      { id: 'f-inbox', parentId: null, name: 'Inbox', role: 'inbox' },
      { id: 'f-sent', parentId: null, name: 'Sent Items', role: 'sentitems' },
      { id: 'f-projects', parentId: 'f-inbox', name: 'Projects', role: null },
      { id: 'f-junk', parentId: null, name: 'Junk Email', role: 'junkemail' },
      { id: 'f-deleted', parentId: null, name: 'Deleted Items', role: 'deleteditems' },
      { id: 'f-old', parentId: 'f-deleted', name: 'Old', role: null },
    ]);
    ingest(id, [message('m1', 1_000)]);
    finishOutlookMailImport(db, id, 9_000);
    const [summary] = outlookMailSummaries(db);
    expect(summary).toMatchObject({
      count: 1,
      lastSuccess: 9_000,
      lowerBound: 10,
      heldFolders: { count: 3, names: ['Inbox', 'Projects', 'Sent Items'] },
    });
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(id);
    expect(outlookMailSummaries(db)[0]).toMatchObject({ count: 0, heldFolders: { count: 0, names: [] } });
  });

  it('names at most twenty held folders and counts them all', () => {
    const id = account('me@outlook.example');
    applyOutlookFolderTree(
      db,
      id,
      Array.from({ length: 25 }, (_, i) => ({
        id: `f${i}`,
        parentId: null,
        name: `Folder ${String(i).padStart(2, '0')}`,
        role: null,
      })),
    );
    const held = outlookMailSummaries(db)[0]!.heldFolders!;
    expect(held.count).toBe(25);
    expect(held.names).toHaveLength(20);
    expect(held.names[0]).toBe('Folder 00');
  });
});

describe('Outlook Mail detail', () => {
  it('reads subject, participants, folder, read and flag, attachments by kind and the import fields', () => {
    const id = account('me@outlook.example');
    ingest(id, [
      message('full', 4_000, {
        title: 'Quarterly plan',
        body: '<p>Plan for the quarter</p>',
        bodyFormat: 'html',
        threadId: 'conv-1',
        internetMessageId: '<full@example.test>',
        folder: { id: 'f-archive', role: 'archive', name: 'Archive', held: true },
        isRead: false,
        flagged: true,
        categories: ['Blue', 'Clients'],
        headers: [{ name: 'X-Mailer', value: 'Outlook' }],
        deepLink: 'https://outlook.office.com/mail/full',
        participants: [
          { role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana' },
          { role: 'to', kind: 'email', value: 'bo@example.test', name: 'Bo' },
          { role: 'to', kind: 'email', value: 'cy@example.test' },
          { role: 'cc', kind: 'email', value: 'di@example.test', name: 'Di' },
        ],
        attachments: [
          {
            attachmentId: 'att-pdf',
            kind: 'file',
            filename: 'plan.pdf',
            mimeType: 'application/pdf',
            size: 1234,
            isInline: false,
            contentId: null,
            link: null,
          },
          {
            attachmentId: 'att-mail',
            kind: 'item',
            filename: 'Earlier thread',
            mimeType: 'message/rfc822',
            size: 900,
            isInline: false,
            contentId: null,
            link: null,
          },
          {
            attachmentId: 'att-link',
            kind: 'reference',
            filename: 'Plan',
            mimeType: 'application/octet-stream',
            size: null,
            isInline: false,
            contentId: null,
            link: 'https://contoso.sharepoint.com/plan',
          },
        ],
      }),
    ]);
    db.prepare(
      `UPDATE outlook_mail_attachment_downloads SET state='downloaded',byte_count=1234
       WHERE attachment_id=(SELECT id FROM outlook_mail_attachments WHERE attachment_key='att-pdf')`,
    ).run();

    const detail = inspectOutlookMail(db, recordId('full'), getSourceAccount(db, id))!;
    expect(inspectContent(db, recordId('full'))).toEqual(detail);
    expect(detail).toMatchObject({
      id: recordId('full'),
      source: 'outlook-mail',
      accountId: id,
      accountLabel: 'me@outlook.example',
      title: 'Quarterly plan',
      bodyFormat: 'html',
      folder: 'Archive',
      read: false,
      flagged: true,
      categories: ['Blue', 'Clients'],
      deepLinkUri: 'https://outlook.office.com/mail/full',
      enabled: true,
    });
    expect(detail.participants.map((p) => [p.role, p.name, p.address])).toEqual([
      ['sender', 'Ana', 'ana@example.test'],
      ['to', 'Bo', 'bo@example.test'],
      ['to', '', 'cy@example.test'],
      ['cc', 'Di', 'di@example.test'],
    ]);
    expect(detail.attachments.map((a) => [a.filename, a.kind, a.state, a.link])).toEqual([
      // In Microsoft attachment-id order.
      ['Plan', 'reference', 'missing', 'https://contoso.sharepoint.com/plan'],
      ['Earlier thread', 'item', 'pending', null],
      ['plan.pdf', 'file', 'downloaded', null],
    ]);
    expect(detail.attachments.find((a) => a.kind === 'file')).toMatchObject({ bytes: 1234, size: 1234 });
    const labels = detail.fields.map((f) => f.label);
    for (const label of [
      'Stored ID',
      'Message ID',
      'Conversation',
      'Internet Message ID',
      'Received',
      'Sent',
      'Categories',
      'X-Mailer',
    ])
      expect(labels, label).toContain(label);
    const field = (label: string) => detail.fields.find((f) => f.label === label)?.value;
    expect(field('Conversation')).toBe('conv-1');
    expect(field('Internet Message ID')).toBe('<full@example.test>');
    expect(field('Received')).toBe(new Date(4_000).toISOString());
    expect(field('Sent')).toBe(new Date(3_999).toISOString());
    expect(field('Categories')).toBe('Blue, Clients');
    expect(field('X-Mailer')).toBe('Outlook');
    // Coverage counts file transfers only: the cloud link is neither pending nor failed.
    expect(outlookMailSummaries(db)[0]).toMatchObject({
      pendingAttachments: 1,
      failedAttachments: 0,
      storedAttachments: 1,
    });
    db.prepare(
      "UPDATE outlook_mail_attachment_downloads SET state='downloaded',byte_count=120,relative_path=account_id||'/Outlook preview - Earlier thread.txt' WHERE attachment_id=(SELECT id FROM outlook_mail_attachments WHERE attachment_key='att-mail')",
    ).run();
    expect(
      inspectOutlookMail(db, recordId('full'), getSourceAccount(db, id))!.attachments.find((a) => a.kind === 'item'),
    ).toMatchObject({ filename: 'Outlook preview - Earlier thread.txt', mimeType: 'text/plain', size: 120 });
    expect(
      db
        .prepare(
          `SELECT title,mime,sizeBytes FROM (${knowledgeAttachmentSourceSql('outlook-mail')}) WHERE title LIKE 'Outlook preview%'`,
        )
        .get(),
    ).toEqual({ title: 'Outlook preview - Earlier thread.txt', mime: 'text/plain', sizeBytes: 120 });
  });
  it('returns null for a message outside the held folders, and refuses a record whose message row is missing', () => {
    const id = account('me@outlook.example');
    ingest(id, [
      message('junk', 2_000, { folder: { id: 'f-junk', role: 'junkemail', name: 'Junk Email', held: false } }),
      message('lost', 3_000),
    ]);
    const owner = getSourceAccount(db, id);
    expect(inspectOutlookMail(db, recordId('junk'), owner)).toBeNull();
    const lost = recordId('lost');
    db.prepare('DELETE FROM outlook_mail_messages WHERE record_id=?').run(lost);
    expect(() => inspectOutlookMail(db, lost, owner)).toThrow('source-registry-inconsistent');
  });
});
