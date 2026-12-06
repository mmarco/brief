import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db';
import { appleMailDriverFixture } from './testing/appleMailDriverFixture';
import {
  buildEmlxFile,
  buildFixtureEnvelopeIndex,
  writeFixtureEmlxStore,
  FIXTURE_INBOX_URL,
} from '../connectors/apple-mail/test-fixtures';
import { runAppleMailSource, type AppleMailRunOptions } from './appleMailSourceDriver';
import { verifiedAppleMailFile, hashAppleMailFile } from './storage/appleMailFileStore';
import { downloadedAppleMailBodies } from '../db/apple/appleMailFiles';
import { appleMailAccounts } from '../db/apple/appleMailAccounts';

const LIMIT = 32 * 1024 * 1024;

it('retains a full private file when the selected body exceeds its hydration envelope budget, and leaves the body queue', async () => {
  const f = await appleMailDriverFixture();
  try {
    const bytes = LIMIT + 1;
    writeFixtureEmlxStore({
      mailRoot: join(f.root, 'Mail'),
      files: [{ rowid: 1, contents: buildEmlxFile('Content-Type: text/plain\r\n\r\n' + 'x'.repeat(bytes)) }],
    });
    // An oversized body is a property of that copy, not a failed check.
    await expect(runAppleMailSource(f.db, f.options)).resolves.toMatchObject({ contentSeen: 1 });
    expect(f.db.prepare('SELECT body,body_status FROM apple_mail_messages').get()).toEqual({
      body: '',
      body_status: 'not-downloaded',
    });
    const file = f.db
      .prepare('SELECT attachment_id,state,byte_count,error_code FROM apple_mail_attachment_downloads')
      .get() as { attachment_id: string; state: string; byte_count: number; error_code: string | null };
    expect(file).toMatchObject({ state: 'downloaded', byte_count: bytes, error_code: 'mail-body-envelope-limit' });
    expect(await verifiedAppleMailFile(f.db, f.options.filesRoot, file.attachment_id)).not.toBeNull();
    expect(f.db.prepare('SELECT phase FROM apple_mail_cutover_state').get()).not.toEqual({ phase: 'error' });
    expect([...downloadedAppleMailBodies(f.db, appleMailAccounts(f.db)[0]!.id)]).toEqual([]);
  } finally {
    f.db.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it('hydrates the next body when the head of the body queue is oversized, and never selects the oversized one again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-mail-body-queue-'));
  const mail = join(root, 'Mail');
  mkdirSync(join(mail, 'MailData'), { recursive: true });
  const indexPath = join(mail, 'MailData/Envelope Index');
  const message = (rowid: number) => ({
    rowid,
    messageIdHeader: `<m${rowid}@example.test>`,
    subject: `Message ${rowid}`,
    subjectPrefix: '',
    summary: 'preview',
    senderAddress: 'sender@gmail.com',
    senderName: 'Sender',
    recipients: [],
    dateReceivedSec: 100000 + rowid,
    dateSentSec: 99999,
    conversationId: rowid,
    deleted: 0,
    mailboxUrl: FIXTURE_INBOX_URL,
  });
  const source = buildFixtureEnvelopeIndex([message(1), message(2)]);
  source.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
  await source.backup(indexPath);
  source.close();
  writeFixtureEmlxStore({
    mailRoot: mail,
    files: [1, 2].map((rowid) => ({
      rowid,
      contents: buildEmlxFile(`Content-Type: text/plain\r\n\r\nBody ${rowid}\r\n`),
    })),
  });
  const db = open(join(root, 'brief.db'));
  try {
    const head = (): string =>
      (
        db.prepare('SELECT id FROM apple_mail_attachments WHERE body_format IS NOT NULL ORDER BY id LIMIT 1').get() as {
          id: string;
        }
      ).id;
    const options: AppleMailRunOptions = {
      indexPath,
      activate: true,
      controlGeneration: 0,
      days: 365,
      workDomains: [],
      filesRoot: join(root, 'source-files'),
      signal: new AbortController().signal,
      now: () => 100010000,
      // Make whichever body sorts first oversized once its copy is published (sparse, so cheap).
      fileHooks: {
        onDownloaded: async (job, path) => {
          if (job.id !== head()) return;
          truncateSync(path, LIMIT + 1);
          const info = await hashAppleMailFile(path);
          db.prepare('UPDATE apple_mail_attachment_downloads SET byte_count=?,digest=? WHERE attachment_id=?').run(
            info.bytes,
            info.digest,
            job.id,
          );
        },
      },
    };
    await runAppleMailSource(db, options);
    const rows = db
      .prepare(
        `SELECT a.id,m.body,m.body_status status,d.error_code error FROM apple_mail_attachments a JOIN apple_mail_messages m ON m.record_id=a.record_id
            JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id WHERE a.body_format IS NOT NULL ORDER BY a.id`,
      )
      .all() as Array<{ id: string; body: string; status: string; error: string | null }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ body: '', status: 'not-downloaded', error: 'mail-body-envelope-limit' });
    expect(rows[1]).toMatchObject({ status: 'ok', error: null });
    expect(rows[1]!.body).toMatch(/^Body \d/);
    const account = appleMailAccounts(db)[0]!.id;
    expect([...downloadedAppleMailBodies(db, account)]).toEqual([]);
    // The next file drain has nothing to retry and does not fail on the oversized copy.
    await expect(runAppleMailSource(db, { ...options, activate: false, step: 'files' })).resolves.toMatchObject({
      yielded: true,
    });
    expect(
      db.prepare('SELECT error_code FROM apple_mail_attachment_downloads WHERE attachment_id=?').get(rows[0]!.id),
    ).toEqual({ error_code: 'mail-body-envelope-limit' });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
