import { ensureProjectionTarget } from '../db/source/sourceProjection';
import { RAG_RECIPE, RAG_TARGET } from '../db/rag/indexer';
import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import {
  createGmailFixture,
  FIXTURE_HISTORY_BASE,
  FIXTURE_SELF_EMAIL,
  defaultFixtureMessages,
} from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';
import { inboxAccountCounts, isInboxRecord } from '../db/inbox/inboxMembership';
import { inspectionSummaries, listInspectedContent, inspectContent } from '../db/source/sourceInspection';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { GMAIL_SOURCE_STREAM } from '../connectors/gmail/source-connector';
import type { GmailSourceClient } from '../connectors/gmail/source-client';
import { stepContactProjection } from '../db/contacts/contactProjection';
import type { IcloudNoteChange } from '../connectors/apple-notes/source-client';
import { appleNotesControlGeneration } from '../db/apple/appleNotes';
import { runAppleNotesSource } from './appleNotesSourceDriver';
import { createEmailDraft, discardPrivateEmailDraft } from '../db/email-compose/drafts';
import { beginEmailOperation, finishEmailOperation } from '../db/email-compose/operations';
import { recordProviderRevision } from '../db/email-compose/revisions';
it('yields after a committed page without terminal success and resumes to the same corpus', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-yield-')),
    db = open(join(dir, 'fixture.db'));
  try {
    const template = defaultFixtureMessages()[0]!;
    const fixture = createGmailFixture({
      pageSize: 10,
      messages: Array.from({ length: 125 }, (_, i) => ({
        ...template,
        id: `large-${String(i).padStart(4, '0')}`,
        internalDate: Date.now() - i * 60_000,
      })),
    });
    const client = fixture.client();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const options = { workDomains: [], signal: new AbortController().signal, maxCommittedPages: 1 };
    const first = await runGmailSource(db, client, account, options);
    expect(first.yielded).toBe(true);
    expect(sourceCheckpoint(db, account.id, GMAIL_SOURCE_STREAM)).toBeTruthy();
    await stepContactProjection(db, 'US');
    expect(
      (db.prepare('SELECT count(*) n FROM source_participant_identifiers').get() as { n: number }).n,
    ).toBeGreaterThan(0);
    // Another source commits between the yielded Gmail runs.
    const note = (key: string): IcloudNoteChange => ({
      kind: 'note',
      key,
      title: key,
      snippet: null,
      body: null,
      locked: false,
      folderKey: null,
      createdAt: 1,
      modifiedAt: 2,
      deleted: false,
    });
    const notes = await runAppleNotesSource(db, {
      client: {
        account: async () => 'ada@icloud.example',
        changes: async () => ({ changes: [note('n1'), note('n2')], syncToken: 't1', moreComing: false }),
        folders: async () => [],
        records: async () => [],
      },
      activate: true,
      controlGeneration: appleNotesControlGeneration(db),
      signal: new AbortController().signal,
    });
    expect(notes.contentSeen).toBe(2);
    let final = first,
      cycles = 1;
    while (final.yielded && cycles++ < 30) final = await runGmailSource(db, client, account, options);
    expect(final.yielded).not.toBe(true);
    expect(cycles).toBeGreaterThan(1);
    expect(db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 125 });
    expect(db.prepare('SELECT max(revision) n FROM source_records WHERE account_id=?').get(account.id)).toEqual({
      n: 1,
    });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('imports fixture mail through the real repository and hydrates the deferred body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-source-')),
    db = open(join(dir, 'fixture.db'));
  try {
    // The retrieval worker creates the search target at start; source writes then queue work for it.
    ensureProjectionTarget(db, RAG_TARGET, RAG_RECIPE);
    const fixture = createGmailFixture({ pageSize: 2 });
    const client = fixture.client();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const opts = { workDomains: [], signal: new AbortController().signal, filesRoot: join(dir, 'files') };
    const result = await runGmailSource(db, client, account, opts);
    expect(result.contentSeen).toBe(6);
    const summary = inspectionSummaries(db).find((s) => s.accountId === account.id)!;
    expect(summary.count).toBe(6);
    expect(summary.pendingBodies).toBe(0);
    const first = listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = listInspectedContent(db, {
      source: 'gmail',
      accountId: account.id,
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(4);
    const detail = inspectContent(db, first.rows[0]!.id)!;
    expect(detail.source).toBe('gmail');
    expect(detail.bodyMd).not.toContain('<script');
    expect(db.prepare('SELECT count(*) n FROM source_projection_work').get()).toMatchObject({ n: 7 });
    await runGmailSource(db, client, account, opts);
    expect(inspectionSummaries(db).find((s) => s.accountId === account.id)?.count).toBe(6);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('keeps skipped mail in Content and reconciles Inbox label additions and removals from history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-labels-')),
    db = open(join(dir, 'fixture.db'));
  try {
    const message = { ...defaultFixtureMessages()[0]!, labelIds: ['Custom'], historyId: FIXTURE_HISTORY_BASE + 10 };
    const fixture = createGmailFixture({ messages: [message] });
    const client = fixture.client();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const opts = { workDomains: [], signal: new AbortController().signal };
    await runGmailSource(db, client, account, opts);
    const row = listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 10 }).rows[0]!;
    expect(row).toBeDefined();
    expect(isInboxRecord(db, row.id)).toBe(false);
    expect(inboxAccountCounts(db).find((x) => x.accountId === account.id)?.count).toBe(0);
    const query = fixture.calls.find((x) => x.method === 'listSourceMessages')?.args[0];
    expect(query).toEqual(expect.any(String));
    expect(query).not.toContain('in:inbox');
    message.labelIds = ['Custom', 'INBOX'];
    message.historyId++;
    await runGmailSource(db, client, account, opts);
    expect(isInboxRecord(db, row.id)).toBe(true);
    expect(inboxAccountCounts(db).find((x) => x.accountId === account.id)?.count).toBe(1);
    message.labelIds = ['Custom'];
    message.historyId++;
    await runGmailSource(db, client, account, opts);
    expect(isInboxRecord(db, row.id)).toBe(false);
    expect(listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 10 }).rows).toHaveLength(1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it("a draft that Brief deleted through its own writer leaves Drafts at the next check; Gmail's absence alone deletes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-discard-')),
    db = open(join(dir, 'fixture.db'));
  try {
    const template = defaultFixtureMessages()[0]!;
    const discarded = { ...template, id: 'draft-brief-deleted', labelIds: ['DRAFT'], subject: 'Discarded' };
    const elsewhere = { ...template, id: 'draft-deleted-elsewhere', labelIds: ['DRAFT'], subject: 'Gone' };
    const messages = [discarded, elsewhere];
    const fixture = createGmailFixture({ messages });
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const opts = { workDomains: [], signal: new AbortController().signal };
    await runGmailSource(db, fixture.client(), account, opts);
    const drafts = () =>
      (
        db
          .prepare(
            "SELECT r.native_key k FROM gmail_messages m JOIN source_records r ON r.id=m.record_id WHERE m.provider_draft=1 AND r.state='live' ORDER BY k",
          )
          .all() as { k: string }[]
      ).map((row) => row.k);
    expect(drafts()).toEqual(['draft-brief-deleted', 'draft-deleted-elsewhere']);

    // Brief saved the first draft, then deleted it through its writer, and Gmail confirmed it gone (task 17.1).
    const draft = createEmailDraft(db, {
      accountId: account.id,
      provider: 'gmail',
      generation: account.generation,
      kind: 'draft',
      fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Discarded', markdown: 'Hello' },
      now: 1,
    });
    recordProviderRevision(db, {
      draftId: draft.id,
      localRevision: 1,
      operationId: 'save',
      snapshot: {
        binding: {
          provider: 'gmail',
          accountId: account.id,
          generation: account.generation,
          draftId: 'native-draft',
          messageId: discarded.id,
        },
        revision: { provider: 'gmail', token: discarded.id, semanticFingerprint: 'a'.repeat(64) },
        message: {
          from: FIXTURE_SELF_EMAIL,
          to: ['ana@example.test'],
          cc: [],
          bcc: [],
          subject: 'Discarded',
          html: '<p>Hello</p>',
          text: 'Hello',
          semanticFingerprint: 'a'.repeat(64),
          files: [],
          thread: null,
        },
      },
      stage: 'committed',
      now: 2,
    });
    const operation = beginEmailOperation(db, draft.id, 1, 'discard', 3);
    finishEmailOperation(db, operation.id, 'settled', 4);
    discardPrivateEmailDraft(db, draft.id, 4);
    messages.splice(0, messages.length);
    await runGmailSource(db, fixture.client(), account, opts);
    expect(drafts()).toEqual(['draft-deleted-elsewhere']);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('hydrates a deferred body using its MIME charset while keeping binary attachments out of the body', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'gmail-charset-')),
    db = open(join(dir, 'db'));
  try {
    const fixture = createGmailFixture();
    const base = fixture.client();
    const client: GmailSourceClient = {
      ...base,
      // The deferred body declares Latin-1 and its download returns Latin-1 bytes.
      getSourceMessage: async (id) => {
        const raw = await base.getSourceMessage(id);
        const part = raw.payload.parts?.[0];
        if (id === 'fx000004' && part?.body) {
          part.headers = [{ name: 'Content-Type', value: 'text/html; charset=iso-8859-1' }];
          part.body.size = 4;
        }
        return raw;
      },
      downloadSourceAttachment: async (_message, _attachment, path) => {
        writeFileSync(path, Buffer.from([99, 97, 102, 233]));
      },
    };
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    await runGmailSource(db, client, account, {
      workDomains: [],
      signal: new AbortController().signal,
      filesRoot: join(dir, 'files'),
    });
    expect(
      db.prepare("SELECT body,normalized_body,body_status FROM gmail_messages WHERE message_id='fx000004'").get(),
    ).toEqual({ body: 'café', normalized_body: 'café', body_status: 'ok' });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('hydrates the next deferred body when the head of the body queue is oversized, and never selects the oversized one again', async () => {
  const { truncateSync } = await import('node:fs');
  const { downloadedGmailBodies } = await import('../db/gmail/gmailFiles');
  const dir = mkdtempSync(join(tmpdir(), 'gmail-body-queue-')),
    db = open(join(dir, 'db'));
  try {
    const template = defaultFixtureMessages().find((m) => m.id === 'fx000004')!;
    const fixture = createGmailFixture({
      messages: [
        ...defaultFixtureMessages(),
        { ...template, id: 'fx000007', bodyAttachmentId: 'ANGjdJ_fixture_second_body' },
      ],
    });
    const client = fixture.client();
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const head = (): string =>
      (
        db.prepare('SELECT id FROM gmail_attachments WHERE body_format IS NOT NULL ORDER BY id LIMIT 1').get() as {
          id: string;
        }
      ).id;
    const opts = {
      workDomains: [],
      signal: new AbortController().signal,
      filesRoot: join(dir, 'files'),
      // Make whichever body sorts first oversized once its copy is published (sparse, so cheap).
      fileHooks: {
        onDownloaded: async (job: { id: string }, path: string) => {
          if (job.id !== head()) return;
          truncateSync(path, 32 * 1024 * 1024 + 1);
          db.prepare('UPDATE gmail_attachment_downloads SET byte_count=? WHERE attachment_id=?').run(
            32 * 1024 * 1024 + 1,
            job.id,
          );
        },
      },
    };
    await runGmailSource(db, client, account, opts);
    const rows = db
      .prepare(
        `SELECT a.id,m.body_status status,d.error_code error FROM gmail_attachments a JOIN gmail_messages m ON m.record_id=a.record_id
   JOIN gmail_attachment_downloads d ON d.attachment_id=a.id WHERE a.body_format IS NOT NULL ORDER BY a.id`,
      )
      .all() as Array<{ id: string; status: string; error: string | null }>;
    expect(rows).toEqual([
      { id: rows[0]!.id, status: 'not-downloaded', error: 'mail-body-envelope-limit' },
      { id: rows[1]!.id, status: 'ok', error: null },
    ]);
    expect([...downloadedGmailBodies(db, account.id)]).toEqual([]);
    await expect(runGmailSource(db, client, account, { ...opts, step: 'files' })).resolves.toMatchObject({
      yielded: true,
    });
    expect(
      db.prepare('SELECT error_code FROM gmail_attachment_downloads WHERE attachment_id=?').get(rows[0]!.id),
    ).toEqual({ error_code: 'mail-body-envelope-limit' });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
