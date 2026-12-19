/**
 * The Apple Mail driver (add-browser-session-sources tasks 10.1 and 10.2): a fake client of the seam drives 1 run, the
 * import completes before its file pass, and the worker's dispatch starts no iCloud import while the removal of the
 * earlier local Apple data is pending (D9 step 5).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { mailControlGeneration } from '../db/apple/appleMailAccounts';
import { appleMailCleanupPage } from '../db/apple/appleMailFiles';
import { emailAccountFacts } from '../db/email-compose/accounts';
import { ownAppleMailAddresses } from '../db/contacts/ownAddresses';
import { fakeIcloudMail } from '../connectors/apple-mail/testing/fakeIcloudMail';
import type { IcloudMailReads } from '../connectors/apple-mail/source-client';
import { accountImporting } from '../db/source/accountImporting';
import { BrowserNeedsUpdateError } from '../shared/node/browser-session/errors';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import { runAppleMailSource, type AppleMailRunOptions } from './appleMailSourceDriver';
import { runSourceSpec, type SourceDispatchEnv } from './sourceDispatch';
import { replaySourceRetention } from './sourceRetention';
import { cleanupAppleMailFiles } from './storage/appleMailFileStore';
import { inProcessRetentionPorts } from './testing/inProcessRetention';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDb = () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-icloud-mail-driver-'));
  dirs.push(dir);
  return { dir, db: open(join(dir, 'brief.db')) };
};

const NOW = Date.UTC(2026, 11, 6);
const options = (db: Db, dir: string): AppleMailRunOptions => ({
  client: fakeIcloudMail({ now: NOW }),
  activate: true,
  controlGeneration: mailControlGeneration(db),
  days: 30,
  workDomains: [],
  filesRoot: join(dir, 'files'),
  signal: new AbortController().signal,
  now: () => NOW,
});

describe('Apple Mail driver', () => {
  it('refreshes Seen without a new UID or message body', async () => {
    const { dir, db } = tempDb();
    try {
      await runAppleMailSource(db, options(db, dir));
      for (const flags of [32, 0]) {
        const o = options(db, dir);
        const list = o.client.list;
        o.client.list = async (...args) => (await list(...args)).map((row) => ({ ...row, flags }));
        await runAppleMailSource(db, o);
        expect(db.prepare('SELECT read,body FROM apple_mail_messages').get()).toEqual({
          read: flags ? 1 : 0,
          body: 'Hi Ada',
        });
      }
    } finally {
      db.close();
    }
  });
  it('reads through a fake client of the seam for 1 run', async () => {
    const { dir, db } = tempDb();
    try {
      const result = await runAppleMailSource(db, options(db, dir));
      expect(result.accountOutcomes?.map((o) => o.state)).toEqual(['completed']);
      expect(db.prepare('SELECT title,body,read FROM apple_mail_messages').all()).toEqual([
        { title: 'Hello', body: 'Hi Ada', read: 0 },
      ]);
    } finally {
      db.close();
    }
  });

  it('records the iCloud Mail From address as the account own address, for compose and Contacts', async () => {
    const { dir, db } = tempDb();
    try {
      await runAppleMailSource(db, {
        ...options(db, dir),
        client: fakeIcloudMail({ now: NOW, sendFrom: async () => 'ada.mail@icloud.example' }),
      });
      const id = (db.prepare("SELECT id FROM source_accounts WHERE source='apple-mail'").get() as { id: string }).id;
      expect(emailAccountFacts(db, id)).toMatchObject({
        address: 'ada.mail@icloud.example',
        key: 'ada@icloud.example',
      });
      expect(ownAppleMailAddresses(db)).toContain('ada.mail@icloud.example');
    } finally {
      db.close();
    }
  });

  it('records message completion before held file work, and a failed file leaves the import complete', async () => {
    const { dir, db } = tempDb();
    try {
      const o = options(db, dir);
      let phaseAtFile: unknown;
      await runAppleMailSource(db, {
        ...o,
        client: fakeIcloudMail({
          now: NOW,
          attachment: true,
          partBytes: async () => {
            phaseAtFile = db.prepare('SELECT phase,last_success_at FROM apple_mail_cutover_state').get();
            throw Object.assign(new Error('full'), { code: 'ENOSPC' });
          },
        }),
      });
      expect(phaseAtFile).toEqual({ phase: 'complete', last_success_at: NOW });
      // The post-import file sweep, then the boot replay with no deletion accepted: neither touches the import.
      await cleanupAppleMailFiles(db, o.filesRoot);
      expect(appleMailCleanupPage(db)).toEqual([]);
      expect(
        (await replaySourceRetention(db, inProcessRetentionPorts(db, { mailFilesRoot: o.filesRoot })))['apple-mail'],
      ).toEqual({ cleanup: 'complete' });
      expect(db.prepare('SELECT phase FROM apple_mail_cutover_state').get()).toEqual({ phase: 'complete' });
      expect(db.prepare("SELECT count(*) n FROM apple_mail_attachment_downloads WHERE state='failed'").get()).toEqual({
        n: 1,
      });
    } finally {
      db.close();
    }
  });

  describe('a failed run leaves the phase as it was (make-source-imports-resilient 11.5, D10)', () => {
    /** A client whose message lists have another form: the run fails as a changed page. */
    const broken = (): IcloudMailReads => ({
      ...fakeIcloudMail({ now: NOW }),
      list: async () => {
        throw new BrowserNeedsUpdateError('icloud.mail.list');
      },
    });
    const state = (db: Db) => {
      const id = db.prepare("SELECT id FROM source_accounts WHERE source='apple-mail'").pluck().get() as string;
      const row = db.prepare('SELECT phase,cleanup_error FROM apple_mail_cutover_state WHERE account_id=?').get(id);
      return {
        ...(row as { phase: string; cleanup_error: string | null }),
        importing: accountImporting(db, 'apple-mail', id),
      };
    };

    it('keeps an import that has not finished as importing', async () => {
      const { dir, db } = tempDb();
      try {
        await expect(runAppleMailSource(db, { ...options(db, dir), client: broken() })).rejects.toMatchObject({
          code: 'source-needs-update',
        });
        // The code stays as a log field; no page shows it.
        expect(state(db)).toEqual({ phase: 'importing', cleanup_error: 'source-needs-update', importing: true });
      } finally {
        db.close();
      }
    });

    it('keeps a complete import complete, so the row does not read as importing again', async () => {
      const { dir, db } = tempDb();
      try {
        await runAppleMailSource(db, options(db, dir));
        const before = state(db);
        expect(before).toMatchObject({ phase: 'complete', importing: false });
        await expect(
          runAppleMailSource(db, { ...options(db, dir), activate: false, client: broken() }),
        ).rejects.toMatchObject({ code: 'source-needs-update' });
        expect(state(db)).toEqual({
          phase: 'complete',
          cleanup_error: 'source-needs-update',
          importing: before.importing,
        });
      } finally {
        db.close();
      }
    });
  });

  it('starts no iCloud import while the removal of the earlier local data is pending', async () => {
    const { db, dir } = tempDb();
    try {
      await expect(
        runSourceSpec(
          db,
          join(dir, 'brief.db'),
          {
            kind: 'apple-mail',
            workDomains: [],
            sourceModel: { activate: true, controlGeneration: 0 },
            browser: {
              endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
              account: { provider: 'apple', accountKey: 'ada@icloud.example' },
              origins: PROVIDER_ORIGINS.apple,
            },
          },
          { signal: new AbortController().signal } as unknown as SourceDispatchEnv,
        ),
      ).rejects.toMatchObject({ code: 'apple-removal-pending' });
      expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').pluck().get()).toBe(0);
    } finally {
      db.close();
    }
  });
});
