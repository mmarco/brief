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
import { TeamsStore } from '../teams/store';
import { setDefaultLevels } from '../contacts/contactGroups';
import { currentJob, beginSend } from '../fileIndex/queue';
import { claimPage, discoverFiles, savePage } from '../fileIndex/queue';
import { readFileEvidence } from '../fileIndex/read';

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
  it('rejects Never before dispatch and read, drops late replies and rebuilds an eligible copy', async () => {
    seedMail('never-file');
    await indexAll(db);
    db.exec('UPDATE source_connections SET enabled=1');
    db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded',digest=?,byte_count=1024").run('a'.repeat(64));
    setDefaultLevels(db, { unknown: 'quiet' }, 1);
    discoverFiles(db, [], {});
    expect(claimPage(db)).toBeUndefined();
    setDefaultLevels(db, { unknown: 'usual' }, 2);
    discoverFiles(db, [], {});
    const first = claimPage(db)!;
    const data = {
      nativeText: 'Arboretum',
      ocr: '',
      description: '',
      model: 'fixture',
      status: 'ready',
      pageCount: 2,
      vector: null,
    };
    expect(savePage(db, first, data)).toBe(true);
    const late = claimPage(db)!;
    setDefaultLevels(db, { unknown: 'quiet' }, 3);
    expect(currentJob(db, late)).toBe(false);
    expect(beginSend(db, late, 1000, new Date())).toBe(false);
    expect(savePage(db, late, data)).toBe(false);
    expect(readFileEvidence(db, first.id, first.revision, 1)).toBeNull();
    expect(listKnowledge(db, { ...recent, q: 'Arboretum' }).rows).toHaveLength(0);
    discoverFiles(db, [], {});
    setDefaultLevels(db, { unknown: 'forward' }, 4);
    discoverFiles(db, [], {});
    expect(claimPage(db)).toMatchObject({ id: first.id, next_page: 1 });
  });
  it('matches a held PDF page and fences account filters, replacements and import windows', async () => {
    const mail = seedMail('file');
    setDefaultLevels(db, { unknown: 'usual' }, 0);
    await indexAll(db);
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(mail.account_id);
    db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded',digest=?,byte_count=1024").run('a'.repeat(64));
    discoverFiles(db, [], { [mail.account_id]: Number.MAX_SAFE_INTEGER });
    expect(claimPage(db)).toBeUndefined();
    discoverFiles(db, [], {});
    const job = claimPage(db)!;
    expect(job.title).toBe('Roadmap.pdf');
    const data = {
      nativeText: '',
      description: '',
      ocr: '',
      status: 'ready',
      model: 'fixture',
      vector: null,
      pageCount: 2,
    };
    savePage(db, job, data);
    savePage(db, claimPage(db)!, { ...data, ocr: 'Steamboat' });
    expect(listKnowledge(db, { ...recent, q: 'Steamboat' }).rows[0]?.matchedPage).toBe(2);
    expect(readFileEvidence(db, job.id, job.revision, 2)?.ocr).toBe('Steamboat');
    db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(mail.account_id);
    expect(readFileEvidence(db, job.id, job.revision, 2)).toBeNull();
    expect(listKnowledge(db, { ...recent, q: 'Steamboat' }).rows).toHaveLength(0);
    db.prepare('UPDATE source_connections SET generation=generation-1 WHERE account_id=?').run(mail.account_id);
    db.prepare('UPDATE gmail_attachment_downloads SET digest=?').run('b'.repeat(64));
    expect(readFileEvidence(db, job.id, job.revision, 2)).toBeNull();
  });
  const inbox = { ...recent, layout: 'inbox', sort: 'name' } as const;
  function seedPair() {
    return seedRecord(db, 'gmail', 'multi', {
      edit(payload) {
        if (payload.source === 'gmail')
          payload.attachments = [
            { ...file, filename: 'A.pdf' },
            { ...file, filename: 'Z.pdf', partKey: '3', attachmentId: 'third' },
          ];
      },
    });
  }
  it('groups only matching Inbox files before paging and keeps each child selectable', () => {
    seedPair();
    seedMail('other');
    const first = listKnowledge(db, { ...inbox, limit: 1 });
    expect(first.total).toBe(3);
    expect(first.rows[0]?.messageGroup?.count).toBe(2);
    const next = listKnowledge(db, { ...inbox, limit: 1, cursor: first.nextCursor! });
    expect(next.rows.map((r) => r.title)).toEqual(['Roadmap.pdf']);
    expect(next.nextCursor).toBeNull();
    const groupKey = first.rows[0]!.messageGroup!.key;
    const children = listKnowledge(db, { ...inbox, groupKey, limit: 1 });
    expect(children.rows[0]?.title).toBe('A.pdf');
    expect(listKnowledge(db, { ...inbox, groupKey, cursor: children.nextCursor! }).rows[0]?.title).toBe('Z.pdf');
    expect(listKnowledge(db, { ...inbox, q: 'Z.pdf' }).rows[0]?.messageGroup).toBeUndefined();
    for (const layout of ['table', 'gallery'] as const)
      expect(listKnowledge(db, { ...inbox, layout }).rows).toHaveLength(3);
  });

  it('counts distinct other matching messages only for verified local bytes', () => {
    const pair = seedPair();
    seedRecord(db, 'gmail', 'copy', {
      accountKey: 'other@example.test',
      edit(p) {
        if (p.source === 'gmail') p.attachments = [file];
      },
    });
    const mark = db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded',digest=?,byte_count=1024");
    const children = () =>
      listKnowledge(db, { ...inbox, groupKey: listKnowledge(db, inbox).rows[0]!.messageGroup!.key }).rows;
    expect(listKnowledge(db, inbox).rows.every((r) => !r.otherMessages)).toBe(true);
    mark.run('a'.repeat(64));
    expect(listKnowledge(db, inbox).rows.find((r) => r.title === 'Roadmap.pdf')?.otherMessages).toBe(1);
    expect(children().map((r) => r.otherMessages)).toEqual([1, 1]);
    expect(
      listKnowledge(db, { ...inbox, accountId: pair.account_id, q: 'A.pdf' }).rows[0]?.otherMessages,
    ).toBeUndefined();
    db.prepare('UPDATE gmail_attachment_downloads SET digest=? WHERE account_id<>?').run(
      'b'.repeat(64),
      pair.account_id,
    );
    expect(children().every((r) => !r.otherMessages)).toBe(true);
  });
  it('lists a held Teams file by its message and excludes a body link', () => {
    const account = 'tenant:ada@example.test';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
      account,
      'ada@example.test',
      'tenant',
    );
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
    new TeamsStore(db, account).commit({
      accountKey: account,
      stream: 'c',
      previous: null,
      next: '1',
      conversations: [{ id: 'c', kind: 'channel', teamId: 't', name: 'Design' }],
      messages: [
        {
          id: 'm',
          conversation: 'c',
          author: 'ada',
          body: 'See https://example.test/linked.pdf',
          sentAt: 100,
          revision: 1,
          parent: null,
          deleted: false,
          mentions: [],
          reactions: [],
          files: [{ id: 'file-1', name: 'Roadmap.pdf' }],
        },
      ],
    });
    const page = listKnowledge(db, { ...recent, view: 'attachments', source: 'teams' });
    expect(page.rows).toMatchObject([{ source: 'teams', title: 'Roadmap.pdf', availability: 'online' }]);
    expect(page.rows[0]?.key).toMatchObject({ kind: 'attachment', attachmentId: 'file-1' });
    expect(
      inspectKnowledgeFile(db, page.rows[0]!.key as { kind: 'attachment'; recordId: string; attachmentId: string }),
    ).toMatchObject({
      row: { source: 'teams' },
      actions: [],
      pdf: false,
    });
  });
  it('pages conversation groups in the active file sort order', () => {
    const first = seedMail('sort-one');
    const second = seedMail('sort-two');
    const update = db.prepare('UPDATE gmail_messages SET timestamp=?, thread_id=? WHERE record_id=?');
    update.run(100, 'early', first.id);
    update.run(200, 'late', second.id);
    db.prepare("UPDATE gmail_attachments SET filename='A.pdf' WHERE record_id=? AND part_key='1'").run(first.id);
    for (const sort of ['oldest', 'name'] as const) {
      const query = { ...recent, layout: 'conversations', sort, limit: 1 } as const;
      const page = listKnowledge(db, query);
      expect(page.groups?.[0]?.key).toContain('early');
      expect(listKnowledge(db, { ...query, cursor: page.nextCursor! }).groups?.[0]?.key).toContain('late');
      expect(listKnowledge(db, { ...query, sortDirection: 'desc' }).groups?.[0]?.key).toContain('late');
    }
  });

  it('pages filtered conversation groups and their children without confusing duplicate filenames', () => {
    const first = seedMail('group-one');
    const second = seedMail('group-two');
    db.prepare('UPDATE gmail_messages SET thread_id=? WHERE record_id=?').run('group-one', first.id);
    seedRecord(db, 'gmail', 'group-one-more', {
      edit: (payload) => {
        if (payload.source === 'gmail') {
          payload.threadId = 'group-one';
          payload.attachments = [file];
        }
      },
    });
    seedRecord(db, 'apple-notes', 'standalone');
    const root = listKnowledge(db, { ...recent, layout: 'conversations', limit: 1 });
    expect(root.total).toBe(4);
    expect(root.groups).toHaveLength(1);
    expect(root.nextCursor).not.toBeNull();
    const next = listKnowledge(db, { ...recent, layout: 'conversations', limit: 2, cursor: root.nextCursor! });
    const groups = [...root.groups!, ...next.groups!];
    expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(4);
    expect(new Set(groups.map((group) => group.key)).size).toBe(3);
    const selectedKey = listKnowledge(db, { ...recent, view: 'attachments' }).rows.find(
      (row) => row.key.kind === 'attachment' && row.key.recordId === first.id,
    )?.key;
    if (selectedKey?.kind !== 'attachment') throw new Error('Fixture attachment missing');
    const page = listKnowledge(db, {
      ...recent,
      layout: 'conversations',
      groupKey: groups.find((group) => group.count === 2 && group.source === 'gmail')!.key,
      selectedKey,
      limit: 1,
    });
    expect(page.rows).toHaveLength(1);
    expect(page.total).toBe(2);
    expect(page.nextCursor).not.toBeNull();
    expect(
      listKnowledge(db, {
        ...recent,
        layout: 'conversations',
        groupKey: groups.find((group) => group.count === 2 && group.source === 'gmail')!.key,
        cursor: page.nextCursor!,
        limit: 1,
      }).rows,
    ).toHaveLength(1);
    expect(page.selected?.key).toEqual(selectedKey);
    expect(page.rows[0]?.key).not.toEqual({ ...selectedKey, recordId: second.id });
    expect(() => listKnowledge(db, { ...recent, layout: 'conversations', groupKey: 'invalid' })).toThrow(
      'invalid-group',
    );
  });

  it('sorts seven table fields in both directions with stable pagination', () => {
    seedMail('sort-one');
    seedMail('sort-two');
    for (const sort of ['name', 'sender', 'conversation', 'source', 'size', 'date', 'availability'] as const) {
      for (const sortDirection of ['asc', 'desc'] as const) {
        const first = listKnowledge(db, { ...recent, view: 'attachments', sort, sortDirection, limit: 1 });
        const second = listKnowledge(db, {
          ...recent,
          view: 'attachments',
          sort,
          sortDirection,
          limit: 1,
          cursor: first.nextCursor!,
        });
        expect(first.rows).toHaveLength(1);
        expect(second.rows).toHaveLength(1);
        expect(first.rows[0]?.key).not.toEqual(second.rows[0]?.key);
      }
    }
  });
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
