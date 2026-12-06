import { ensureProjectionTarget } from '../db/source/sourceProjection';
import { RAG_RECIPE, RAG_TARGET } from '../db/rag/indexer';
import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient } from '../connectors/gmail/gog-client';
import {
  createGmailFixture,
  fixtureTokens,
  FIXTURE_SELF_EMAIL,
  defaultFixtureMessages,
} from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';
import { inboxAccountCounts, isInboxRecord } from '../db/inbox/inboxMembership';
import { inspectionSummaries, listInspectedContent, inspectContent } from '../db/source/sourceInspection';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { GMAIL_SOURCE_STREAM } from '../connectors/gmail/source-connector';
import { stepContactProjection } from '../db/contacts/contactProjection';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { appleNotesControlGeneration } from '../db/apple/appleNotes';
import { runAppleNotesSource } from './appleNotesSourceDriver';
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
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: join(dir, 'gog'),
      tokens: fixtureTokens(),
      credentials: { clientId: 'c', clientSecret: 's' },
      spawnFn: fixture.spawnFn,
      fetchImpl: fixture.fetchImpl,
    });
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const options = { workDomains: [], signal: new AbortController().signal, maxCommittedPages: 1 };
    const first = await runGmailSource(db, client, account, options);
    expect(first.yielded).toBe(true);
    expect(sourceCheckpoint(db, account.id, GMAIL_SOURCE_STREAM)).toBeTruthy();
    await stepContactProjection(db, 'US');
    expect(
      (db.prepare('SELECT count(*) n FROM source_participant_identifiers').get() as { n: number }).n,
    ).toBeGreaterThan(0);
    const notePath = join(dir, 'NoteStore.sqlite');
    makeSourceNoteStore(notePath).close();
    const notes = await runAppleNotesSource(db, {
      path: notePath,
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
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: join(dir, 'gog'),
      tokens: fixtureTokens(),
      credentials: { clientId: 'c', clientSecret: 's' },
      spawnFn: fixture.spawnFn,
      fetchImpl: fixture.fetchImpl,
    });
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
    const message = { ...defaultFixtureMessages()[0]!, labelIds: ['Custom'], historyId: 7_442_010 };
    const fixture = createGmailFixture({ messages: [message] });
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: join(dir, 'gog'),
      tokens: fixtureTokens(),
      credentials: { clientId: 'c', clientSecret: 's' },
      spawnFn: fixture.spawnFn,
      fetchImpl: fixture.fetchImpl,
    });
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    const opts = { workDomains: [], signal: new AbortController().signal };
    await runGmailSource(db, client, account, opts);
    const row = listInspectedContent(db, { source: 'gmail', accountId: account.id, limit: 10 }).rows[0]!;
    expect(row).toBeDefined();
    expect(isInboxRecord(db, row.id)).toBe(false);
    expect(inboxAccountCounts(db).find((x) => x.accountId === account.id)?.count).toBe(0);
    expect(fixture.calls.find((x) => x.joined.includes('users.messages.list'))?.joined).not.toContain('in:inbox');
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
it('hydrates a deferred body using its MIME charset while keeping binary attachments out of the body', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'gmail-charset-')),
    db = open(join(dir, 'db'));
  try {
    const fixture = createGmailFixture();
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: dir,
      tokens: fixtureTokens(),
      credentials: { clientId: 'c', clientSecret: 's' },
      spawnFn: async (args, env, signal) => {
        if (args[0] === 'gmail' && args[1] === 'attachment') {
          const path = args[args.indexOf('--out') + 1]!;
          writeFileSync(path, Buffer.from([99, 97, 102, 233]));
          return { code: 0, stdout: '{}', stderr: '' };
        }
        const result = await fixture.spawnFn(args, env, signal);
        if (args[0] === 'gmail' && args[1] === 'raw' && args[2] === 'fx000004') {
          const raw = JSON.parse(result.stdout);
          raw.payload.parts[0].headers = [{ name: 'Content-Type', value: 'text/html; charset=iso-8859-1' }];
          raw.payload.parts[0].body.size = 4;
          return { ...result, stdout: JSON.stringify(raw) };
        }
        return result;
      },
    });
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
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: dir,
      tokens: fixtureTokens(),
      credentials: { clientId: 'c', clientSecret: 's' },
      spawnFn: fixture.spawnFn,
      fetchImpl: fixture.fetchImpl,
    });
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
