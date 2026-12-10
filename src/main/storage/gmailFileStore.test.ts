import { it, expect, describe, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, symlinkSync, readFileSync, truncateSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import acquisition from '../../connectors/testing/media/acquisition.json';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../../db/index';
import { activateGmail, removeGmailSourceData } from '../../db/gmail/gmailAccounts';
import { BrowserSignInNeededError } from '../../shared/node/browser-session/errors';
import {
  createGmailFixture,
  defaultFixtureMessages,
  FIXTURE_SELF_EMAIL,
  mediaFixtureMessages,
} from '../../connectors/gmail/test-fixtures';
import { runGmailSource } from '../gmailSourceDriver';
import { pendingGmailFile, gmailFileJob, changeGmailFile } from '../../db/gmail/gmailFiles';
import { downloadGmailFiles, cleanupGmailFiles, safeGmailPath, verifiedGmailFile } from './gmailFileStore';
async function setup(attachmentFixtures = false, corpus?: 'media') {
  const dir = mkdtempSync(join(tmpdir(), 'brief-files-')),
    db = open(join(dir, 'db')),
    root = join(dir, 'files');
  const client = createGmailFixture({
    attachmentFixtures,
    ...(corpus ? { messages: [...defaultFixtureMessages(), ...mediaFixtureMessages()] } : {}),
  }).client();
  const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
  await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
  return {
    dir,
    db,
    root,
    client,
    account,
    close: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
it('keeps failed downloads retryable, verifies publication and removes only owned files', async () => {
  const f = await setup();
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      {
        downloadSourceAttachment: async () => {
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        },
      },
      new AbortController().signal,
    );
    expect(gmailFileJob(f.db, id)?.state).toBe('failed');
    changeGmailFile(f.db, id, 'retry');
    await downloadGmailFiles(f.db, f.root, f.account.id, f.account.generation, f.client, new AbortController().signal);
    const path = await verifiedGmailFile(f.db, f.root, id);
    expect(path).not.toBeNull();
    expect(existsSync(path!)).toBe(true);
    const { setSourceEnabled } = await import('../../db/source/sourceAccounts');
    setSourceEnabled(f.db, f.account.id, false);
    expect(await verifiedGmailFile(f.db, f.root, id)).toBe(path);
    expect(() => changeGmailFile(f.db, id, 'retry')).toThrow('reconnect-required');
    const unrelated = join(f.dir, 'unrelated');
    writeFileSync(unrelated, 'keep');
    removeGmailSourceData(f.db, f.account.id);
    await cleanupGmailFiles(f.db, f.root);
    expect(existsSync(path!)).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    expect(() => changeGmailFile(f.db, id, 'cancel')).toThrow('missing-gmail-file');
  } finally {
    f.close();
  }
});
it('discards an automatic transfer that reaches 25 MB before publication', async () => {
  const f = await setup();
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    f.db.prepare('UPDATE gmail_attachments SET declared_size=1,body_format=NULL,content_id=NULL WHERE id=?').run(id);
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      {
        downloadSourceAttachment: async (_message, _attachment, path) => {
          writeFileSync(path, '');
          truncateSync(path, 25_000_000);
        },
      },
      new AbortController().signal,
      {},
      1,
    );
    expect(gmailFileJob(f.db, id)).toMatchObject({
      state: 'failed',
      error_code: 'attachment-auto-size-limit',
      relative_path: null,
      byte_count: null,
    });
    expect(await verifiedGmailFile(f.db, f.root, id)).toBeNull();
    changeGmailFile(f.db, id, 'fetch');
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      {
        downloadSourceAttachment: async (_message, _attachment, path) => {
          writeFileSync(path, '');
          truncateSync(path, 25_000_000);
        },
      },
      new AbortController().signal,
      {},
      1,
    );
    expect(gmailFileJob(f.db, id)).toMatchObject({ state: 'downloaded', error_code: null, byte_count: 25_000_000 });
  } finally {
    f.close();
  }
});
it('keeps attachment-backed message body acquisition outside the message file cutoff', async () => {
  const f = await setup();
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    f.db.prepare("UPDATE gmail_attachments SET declared_size=NULL,body_format='html' WHERE id=?").run(id);
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      {
        downloadSourceAttachment: async (_message, _attachment, path) => {
          writeFileSync(path, '');
          truncateSync(path, 25_000_000);
        },
      },
      new AbortController().signal,
      {},
      1,
    );
    expect(gmailFileJob(f.db, id)).toMatchObject({ state: 'downloaded', byte_count: 25_000_000 });
  } finally {
    f.close();
  }
});
// Task 14.4: a job whose copy is gone reports no stored size (Content shows `bytes` as "N bytes stored" whatever the state).
it('a failure after the bytes were measured, and a Retry of a missing copy, leave no stored size or digest', async () => {
  const f = await setup();
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      f.client,
      new AbortController().signal,
      {
        afterRename: async () => {
          throw Object.assign(new Error('io'), { code: 'EIO' });
        },
      },
      1,
    );
    expect(gmailFileJob(f.db, id)).toMatchObject({
      state: 'failed',
      relative_path: null,
      byte_count: null,
      digest: null,
    });
    changeGmailFile(f.db, id, 'retry');
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      f.client,
      new AbortController().signal,
      {},
      1,
    );
    const path = (await verifiedGmailFile(f.db, f.root, id))!;
    expect(gmailFileJob(f.db, id)?.byte_count).toBeGreaterThan(0);
    rmSync(path);
    expect(await verifiedGmailFile(f.db, f.root, id)).toBeNull();
    changeGmailFile(f.db, id, 'retry');
    expect(gmailFileJob(f.db, id)).toMatchObject({
      state: 'pending',
      relative_path: null,
      byte_count: null,
      digest: null,
    });
    changeGmailFile(f.db, id, 'cancel');
    expect(gmailFileJob(f.db, id)).toMatchObject({ state: 'cancelled', byte_count: null, digest: null });
  } finally {
    f.close();
  }
});
it('fences deletion after rename using an independent connection and cleans late publication', async () => {
  const f = await setup();
  const other = open(join(f.dir, 'db'));
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    await downloadGmailFiles(f.db, f.root, f.account.id, f.account.generation, f.client, new AbortController().signal, {
      afterRename: async () => {
        removeGmailSourceData(other, f.account.id);
      },
    }).catch((e) => expect(String(e)).toContain('stale-generation'));
    expect(gmailFileJob(f.db, id)).toBeUndefined();
    expect(f.db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });
  } finally {
    other.close();
    f.close();
  }
});
it('rejects traversal and symlink paths and detects disappeared files', async () => {
  const f = await setup();
  try {
    await expect(safeGmailPath(f.root, f.account.id, f.account.id + '/../outside')).rejects.toThrow(
      'invalid-file-path',
    );
    await downloadGmailFiles(f.db, f.root, f.account.id, f.account.generation, f.client, new AbortController().signal);
    const row = f.db.prepare('SELECT attachment_id id FROM gmail_attachment_downloads').get() as { id: string };
    const path = (await verifiedGmailFile(f.db, f.root, row.id))!;
    rmSync(path);
    symlinkSync(
      process.platform === 'win32' ? f.dir : '/etc/passwd',
      path,
      process.platform === 'win32' ? 'junction' : 'file',
    );
    expect(await verifiedGmailFile(f.db, f.root, row.id)).toBeNull();
    expect(gmailFileJob(f.db, row.id)?.state).toBe('missing');
  } finally {
    f.close();
  }
});
it('fences an old attempt after cancel/retry even when generation and fingerprint are unchanged', async () => {
  const f = await setup();
  try {
    const { claimGmailFile, currentGmailFile, failGmailFile, finishGmailFile } =
      await import('../../db/gmail/gmailFiles');
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    const old = claimGmailFile(f.db, id, f.account.generation, f.account.id + '/old.tmp', f.account.id + '/old');
    changeGmailFile(f.db, id, 'cancel');
    changeGmailFile(f.db, id, 'retry');
    const current = claimGmailFile(f.db, id, f.account.generation, f.account.id + '/new.tmp', f.account.id + '/new');
    expect(currentGmailFile(f.db, old)).toBe(false);
    expect(() => finishGmailFile(f.db, old)).toThrow('stale-gmail-file');
    failGmailFile(f.db, old, 'old-failure');
    expect(currentGmailFile(f.db, current)).toBe(true);
  } finally {
    f.close();
  }
});

it('propagates a lost session after cleanup without draining pending attachments', async () => {
  const f = await setup(true);
  try {
    const jobs = f.db
      .prepare("SELECT attachment_id id FROM gmail_attachment_downloads WHERE state='pending' ORDER BY attachment_id")
      .all() as Array<{ id: string }>;
    expect(jobs.length).toBeGreaterThan(1);
    const signedOut = new BrowserSignInNeededError();
    let calls = 0;
    let stagedPath = '';
    await expect(
      downloadGmailFiles(
        f.db,
        f.root,
        f.account.id,
        f.account.generation,
        {
          downloadSourceAttachment: async (_message, _attachment, path) => {
            calls++;
            stagedPath = path;
            writeFileSync(path, 'partial bytes');
            throw signedOut;
          },
        },
        new AbortController().signal,
      ),
    ).rejects.toBe(signedOut);
    expect(calls).toBe(1);
    const failed = gmailFileJob(f.db, jobs[0]!.id);
    expect(failed?.state).toBe('failed');
    expect(failed?.temp_path).toBeNull();
    expect(failed?.relative_path).toBeNull();
    for (const job of jobs.slice(1)) expect(gmailFileJob(f.db, job.id)?.state).toBe('pending');
    expect(existsSync(stagedPath)).toBe(false);
    expect(f.db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });
  } finally {
    f.close();
  }
});
it('checks metadata independently of pending files, then drains one account-owned file per pass', async () => {
  const f = await setup(true);
  try {
    const before = f.db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='pending'").get() as {
      n: number;
    };
    expect(before.n).toBeGreaterThan(1);
    const checked = await runGmailSource(f.db, f.client, f.account, {
      workDomains: [],
      signal: new AbortController().signal,
      filesRoot: f.root,
      step: 'metadata',
    });
    expect(checked.yielded).not.toBe(true);
    expect(f.db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='pending'").get()).toEqual(
      before,
    );
    const files = await runGmailSource(f.db, f.client, f.account, {
      workDomains: [],
      signal: new AbortController().signal,
      filesRoot: f.root,
      step: 'files',
      maxFileJobs: 1,
    });
    expect(files.yielded).toBe(true);
    expect(f.db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='pending'").get()).toEqual({
      n: before.n - 1,
    });
  } finally {
    f.close();
  }
});
it('cancels a stalled transfer, cleans its partial bytes, and retries from byte zero', async () => {
  const f = await setup();
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    let partial = '';
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      {
        downloadSourceAttachment: async (_message, _part, path, signal) => {
          partial = path;
          writeFileSync(path, 'partial');
          await new Promise<void>((_resolve, reject) =>
            signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }),
          );
        },
      },
      new AbortController().signal,
      {},
      1,
      { idleMs: 30, pollMs: 5 },
    );
    expect(gmailFileJob(f.db, id)?.state).toBe('failed');
    expect(f.db.prepare('SELECT error_code FROM gmail_attachment_downloads WHERE attachment_id=?').get(id)).toEqual({
      error_code: 'download-stalled',
    });
    expect(existsSync(partial)).toBe(false);
    changeGmailFile(f.db, id, 'retry');
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      f.client,
      new AbortController().signal,
      {},
      1,
    );
    expect(gmailFileJob(f.db, id)?.state).toBe('downloaded');
    expect(await verifiedGmailFile(f.db, f.root, id)).not.toBeNull();
  } finally {
    f.close();
  }
});
it('returns a transfer the pass itself cancelled to pending, with no error code and no partial bytes', async () => {
  const f = await setup();
  try {
    const id = pendingGmailFile(f.db, f.account.id)!.id;
    const pass = new AbortController();
    let partial = '';
    await expect(
      downloadGmailFiles(
        f.db,
        f.root,
        f.account.id,
        f.account.generation,
        {
          downloadSourceAttachment: async (_message, _part, path, signal) => {
            partial = path;
            writeFileSync(path, 'partial');
            // Quit/Cancel: a reasonless abort, whose DOMException code is the number 20.
            pass.abort();
            await new Promise<void>((_resolve, reject) => {
              if (signal!.aborted) reject(signal!.reason);
              else signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
            });
          },
        },
        pass.signal,
      ),
    ).rejects.toThrow();
    expect(
      f.db
        .prepare(
          'SELECT state,error_code,temp_path,relative_path FROM gmail_attachment_downloads WHERE attachment_id=?',
        )
        .get(id),
    ).toEqual({ state: 'pending', error_code: null, temp_path: null, relative_path: null });
    expect(existsSync(partial)).toBe(false);
    await downloadGmailFiles(
      f.db,
      f.root,
      f.account.id,
      f.account.generation,
      f.client,
      new AbortController().signal,
      {},
      1,
    );
    expect(gmailFileJob(f.db, id)?.state).toBe('downloaded');
  } finally {
    f.close();
  }
});

// Value: protects=UAT R02-f/g: same-name attachments with unequal bytes keep distinct readable names and each
// verified copy holds exactly its own bytes, through the real walk and download; an attachment the source cannot
// supply fails without a file; fails_when=the pair collapses to one name or one copy carries the other's bytes;
// why_new=complete-uat-ws07 task 2.3
it('acquires the media corpus pairs under distinct readable names, each with its exact bytes', async () => {
  const f = await setup(false, 'media');
  try {
    for (let pass = 0; pass < 60 && pendingGmailFile(f.db, f.account.id); pass++)
      await downloadGmailFiles(
        f.db,
        f.root,
        f.account.id,
        f.account.generation,
        f.client,
        new AbortController().signal,
      );
    const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
    const corpus = (file: string): Buffer =>
      readFileSync(join(import.meta.dirname, '..', '..', 'connectors', 'testing', 'media', file));
    const rows = f.db
      .prepare("SELECT id, provider_id FROM gmail_attachments WHERE provider_id LIKE 'fxmd%-file-%'")
      .all() as Array<{ id: string; provider_id: string }>;
    const byProvider = new Map(rows.map((r) => [r.provider_id, r.id]));
    const copies = new Map<string, string>();
    for (const message of acquisition.gmail.user)
      for (const [n, declared] of message.attachments.entries()) {
        const id = byProvider.get(`${message.id}-file-${n}`);
        expect(id, `${message.id} ${declared.filename}`).toBeDefined();
        const path = await verifiedGmailFile(f.db, f.root, id!);
        if (declared.file === null) {
          expect(path).toBeNull();
          expect(gmailFileJob(f.db, id!)?.state).toBe('failed');
          continue;
        }
        expect(path, declared.file).not.toBeNull();
        expect(sha(readFileSync(path!)), declared.file).toBe(sha(corpus(declared.file)));
        copies.set(declared.file, basename(path!));
      }
    const [a, b] = [copies.get('formats/pair-report-a.pdf')!, copies.get('formats/pair-report-b.pdf')!];
    const [c, d] = [copies.get('formats/pair-photo-a.png')!, copies.get('formats/pair-photo-b.png')!];
    expect(a).not.toBe(b);
    expect(c).not.toBe(d);
    for (const name of [a, b]) expect(name).toMatch(/^report.*\.pdf$/);
    for (const name of [c, d]) expect(name).toMatch(/^photo.*\.png$/);
  } finally {
    f.close();
  }
});

// add-browser-session-sources task 4.4: the same file work through the Gmail browser client. Each file comes from
// the raw message in the account's page, with the exact bytes of the attachment.
describe('Gmail attachments through the browser client', () => {
  type Fixture = import('../../connectors/gmail/browser/__fixtures__/gmailWeb').GmailWebFixture;
  let server: import('../../shared/node/browser-session/testing/fixturePageServer').FixturePageServer;
  let chromium: import('../../shared/node/browser-session/testing/chromium').TestChromium;
  let browser: import('../../shared/node/browser-session/attach').AttachedBrowser;
  let profileDir: string;
  let fixture: Fixture;
  const EMAIL = 'fixture-user@gmail.com';
  const PAIR_A = Buffer.from('first report bytes'),
    PAIR_B = Buffer.from('second report, other bytes');

  beforeAll(async () => {
    const { startFixturePageServer } = await import('../../shared/node/browser-session/testing/fixturePageServer');
    const { startTestChromium } = await import('../../shared/node/browser-session/testing/chromium');
    const { attachBrowser } = await import('../../shared/node/browser-session/attach');
    server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
      route: (request) => fixture.route(request),
    });
    profileDir = mkdtempSync(join(tmpdir(), 'brief-gmail-files-browser-'));
    chromium = await startTestChromium({ profileDir });
    browser = await attachBrowser(chromium.endpoint);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await chromium?.stop();
    await server?.close();
    rmSync(profileDir, { recursive: true, force: true });
  });

  async function browserSetup() {
    const web = await import('../../connectors/gmail/browser/__fixtures__/gmailWeb');
    const { createGmailBrowserClient } = await import('../../connectors/gmail/browser/client');
    const { createPacer } = await import('../../shared/node/browser-session/pacing');
    const { systemClock } = await import('../../shared/node/browser-session/clock');
    const now = Date.now();
    const pair: import('../../connectors/gmail/browser/__fixtures__/gmailWeb').GmailWebMessage = {
      id: '18c00000000000a1',
      threadId: '18c00000000000a1',
      labelIds: ['INBOX'],
      internalDate: now - 10 * 60_000,
      snippet: 'Two reports',
      raw: web.rawMessage({
        from: 'Ana <ana@example.com>',
        to: EMAIL,
        subject: 'Two reports',
        date: new Date(now - 10 * 60_000),
        messageId: '<pair@fixture.example>',
        text: 'Two reports',
        attachments: [
          { filename: 'report.pdf', type: 'application/pdf', bytes: PAIR_A },
          { filename: 'report.pdf', type: 'application/pdf', bytes: PAIR_B },
        ],
      }),
    };
    fixture = web.createGmailWebFixture({ email: EMAIL, messages: [...web.defaultGmailWebMailbox(EMAIL, now), pair] });
    const page = (await browser.newPage()).page;
    const dir = mkdtempSync(join(tmpdir(), 'brief-files-browser-')),
      db = open(join(dir, 'db')),
      root = join(dir, 'files');
    const client = createGmailBrowserClient(page, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: EMAIL,
    });
    const account = activateGmail(db, EMAIL, 0);
    await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
    return {
      db,
      root,
      client,
      account,
      fixture,
      pdf: web.FIXTURE_PDF_BYTES,
      close: async () => {
        db.close();
        rmSync(dir, { recursive: true, force: true });
        await page.close().catch(() => undefined);
      },
    };
  }

  const drain = async (f: Awaited<ReturnType<typeof browserSetup>>, signal = new AbortController().signal) => {
    for (let pass = 0; pass < 10 && pendingGmailFile(f.db, f.account.id); pass++)
      await downloadGmailFiles(f.db, f.root, f.account.id, f.account.generation, f.client, signal);
  };
  const filesOf = (f: Awaited<ReturnType<typeof browserSetup>>) =>
    f.db
      .prepare('SELECT a.id id, a.provider_id provider FROM gmail_attachments a ORDER BY a.provider_id, a.id')
      .all() as Array<{ id: string; provider: string }>;

  it('writes the exact bytes of each attachment from the raw message', async () => {
    const f = await browserSetup();
    try {
      await drain(f);
      const bytes: Buffer[] = [];
      for (const row of filesOf(f)) {
        const path = await verifiedGmailFile(f.db, f.root, row.id);
        expect(path, row.provider).not.toBeNull();
        bytes.push(readFileSync(path!));
      }
      const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
      expect(bytes.map(sha).sort()).toEqual([f.pdf, PAIR_A, PAIR_B].map(sha).sort());
      expect(f.fixture.stateChanges()).toBe(0);
    } finally {
      await f.close();
    }
  });

  it('keeps the message and a retryable job when a download fails, and downloads on Retry', async () => {
    const f = await browserSetup();
    try {
      const id = pendingGmailFile(f.db, f.account.id)!.id;
      f.fixture.setFailure(503);
      await downloadGmailFiles(
        f.db,
        f.root,
        f.account.id,
        f.account.generation,
        f.client,
        new AbortController().signal,
        {},
        1,
      );
      expect(gmailFileJob(f.db, id)?.state).toBe('failed');
      expect(f.db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 5 });
      f.fixture.setFailure(null);
      changeGmailFile(f.db, id, 'retry');
      await downloadGmailFiles(
        f.db,
        f.root,
        f.account.id,
        f.account.generation,
        f.client,
        new AbortController().signal,
        {},
        1,
      );
      expect(gmailFileJob(f.db, id)?.state).toBe('downloaded');
      expect(await verifiedGmailFile(f.db, f.root, id)).not.toBeNull();
    } finally {
      await f.close();
    }
  });

  it('ends the pass on a lost session and leaves the other files pending', async () => {
    const f = await browserSetup();
    try {
      const pending = () =>
        (f.db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='pending'").get() as { n: number })
          .n;
      const before = pending();
      expect(before).toBeGreaterThan(1);
      f.fixture.setSignedIn(false);
      await expect(
        downloadGmailFiles(f.db, f.root, f.account.id, f.account.generation, f.client, new AbortController().signal),
      ).rejects.toBeInstanceOf(BrowserSignInNeededError);
      expect(pending()).toBe(before - 1);
      expect(f.db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 5 });
    } finally {
      await f.close();
    }
  });
});
