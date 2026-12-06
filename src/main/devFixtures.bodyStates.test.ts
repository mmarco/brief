/**
 * The body states each dev fixture really produces for UAT R01 (complete-uat-ws07 D4, task 1.1). Apple Notes'
 * `states` store is decoded state by state in src/connectors/apple-notes/source-fixtures.test.ts; here the Gmail media
 * corpus goes through the real walk and download. Not applicable, with the reason:
 * - `failed`: a real decode failure cannot be produced benignly (notedata.test.ts, emlx.test.ts cover it);
 * - Apple Mail `partial`: its dev fixture has no `.partial.emlx` message (emlx.test.ts covers it);
 * - iMessage, WhatsApp, Slack: chat messages have no deferred, partial or encrypted bodies.
 */
import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../db/index';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { pendingGmailFile } from '../db/gmail/gmailFiles';
import { GogGmailClient } from '../connectors/gmail/gog-client';
import { createGmailFixture, fixtureTokens, FIXTURE_SELF_EMAIL } from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';
import { downloadGmailFiles } from './storage/gmailFileStore';

// Value: protects=UAT R01-a/b/c have a real record per Gmail body state after the import and its downloads
// (ok, source-empty, and a deferred body that stays not-downloaded because its part 404s); fails_when=the media
// corpus's missing body downloads or a state disappears from the fixture; why_new=complete-uat-ws07 task 1.1
it('the Gmail media corpus yields ok, source-empty and a lasting not-downloaded body', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-body-states-'));
  const db = open(join(dir, 'db'));
  try {
    const fx = createGmailFixture({ corpus: 'media' });
    const client = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: dir,
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: fixtureTokens(),
      spawnFn: fx.spawnFn,
    });
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    for (let pass = 0; pass < 60 && pendingGmailFile(db, account.id); pass++)
      await downloadGmailFiles(
        db,
        join(dir, 'files'),
        account.id,
        account.generation,
        client,
        new AbortController().signal,
      );
    const status = (provider: string): string | undefined =>
      (
        db
          .prepare(
            'SELECT m.body_status s FROM gmail_messages m JOIN gmail_attachments a ON a.record_id=m.record_id WHERE a.provider_id=?',
          )
          .get(provider) as { s: string } | undefined
      )?.s;
    const statuses = new Set(
      (db.prepare('SELECT body_status s FROM gmail_messages').all() as Array<{ s: string }>).map((r) => r.s),
    );
    expect([...statuses].sort()).toEqual(['not-downloaded', 'ok', 'source-empty']);
    expect(status('fxmd0006-file-0')).toBe('not-downloaded');
    expect(status('fxmd0001-file-0')).toBe('ok');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
