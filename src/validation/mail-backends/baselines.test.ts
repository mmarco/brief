import { it, expect } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { open } from '../../db';
import { createRun, removeRunDirectory } from './run';
import { gmailBaseline, appleBaseline } from './baselines';
import { GogGmailClient } from '../../connectors/gmail/gog-client';
import { createGmailFixture, fixtureTokens, FIXTURE_SELF_EMAIL } from '../../connectors/gmail/test-fixtures';
import {
  buildFixtureEnvelopeIndex,
  writeFixtureEmlxStore,
  buildEmlxFile,
  FIXTURE_INBOX_URL,
} from '../../connectors/apple-mail/test-fixtures';
it('runs both source drivers against run-owned DBs and file jobs', async () => {
  const run = createRun('a'.repeat(40)),
    now = 1789819200000;
  try {
    const fixture = createGmailFixture({ nowMs: () => now });
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: join(run.root, 'gog'),
      tokens: fixtureTokens(),
      credentials: { clientId: 'fixture', clientSecret: 'fixture' },
      spawnFn: fixture.spawnFn,
      fetchImpl: fixture.fetchImpl,
    });
    expect((await gmailBaseline(run, client, FIXTURE_SELF_EMAIL, now)).contentSeen).toBe(6);
    const mailRoot = join(run.root, 'Mail');
    mkdirSync(join(mailRoot, 'MailData'), { recursive: true, mode: 0o700 });
    const indexPath = join(mailRoot, 'MailData', 'Envelope Index');
    const source = buildFixtureEnvelopeIndex([
      {
        rowid: 1,
        messageIdHeader: '<fixture@test.invalid>',
        subject: 'Fixture',
        subjectPrefix: '',
        summary: '',
        senderAddress: 'sender@test.invalid',
        senderName: 'Sender',
        recipients: [],
        dateReceivedSec: now / 1000 - 100,
        dateSentSec: now / 1000 - 101,
        conversationId: 1,
        deleted: 0,
        mailboxUrl: FIXTURE_INBOX_URL,
      },
    ]);
    source.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
    await source.backup(indexPath);
    source.close();
    writeFixtureEmlxStore({
      mailRoot,
      files: [{ rowid: 1, contents: buildEmlxFile('Content-Type: text/plain\r\n\r\nFixture body') }],
    });
    expect((await appleBaseline(run, indexPath, now)).contentSeen).toBe(1);
    for (const [lane, count, table] of [
      ['gmail', 6, 'gmail_messages'],
      ['apple-mail', 1, 'apple_mail_messages'],
    ] as const) {
      const db = open(join(run.root, lane, 'source.db'));
      try {
        expect(db.prepare(`SELECT count(*) n FROM ${table}`).get()).toEqual({ n: count });
      } finally {
        db.close();
      }
    }
  } finally {
    removeRunDirectory(run);
  }
});
