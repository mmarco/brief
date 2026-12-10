/**
 * UAT R02/R03 over real fixture acquisition (complete-uat-ws07 tasks 2.3 and 2.4): the media corpus, added to both
 * fixture Gmail mailboxes before each Google sign-in (`gmailMediaCorpus.ts`, add-browser-session-sources task 17.1),
 * is acquired as decodable files with known bytes. Same-name
 * pairs keep distinct readable copies with their own bytes; Reveal selects each exact copy; a live media grant serves
 * only its own record, never another account's; and deleting one account revokes its grants and file actions while
 * the other account keeps working.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { openSettings } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, clearFixtureMailbox, gmailImportComplete } from './helpers/gmailFixtureMail';
import { mediaGmailId, mediaGmailMessages } from './helpers/gmailMediaCorpus';
import { pairWhatsappFixture } from './helpers/whatsappSending';

/** Main's fixture WhatsApp Web controls that this spec uses (fixture mode only). */
type WhatsappMediaControl = {
  __briefBrowserFixture: {
    whatsapp: {
      addChat(chat: { jid: string; name: string; messages: unknown[] }): void;
      holdMedia(on: boolean): void;
    };
  };
};

const ME = 'fixture-user@gmail.com';
const WORK = 'fixture-work@example.com';
const CORPUS = resolve('src/connectors/testing/media');
const acquisition = JSON.parse(readFileSync(join(CORPUS, 'acquisition.json'), 'utf8')) as {
  gmail: Record<
    'user' | 'work',
    Array<{ id: string; attachments: Array<{ file: string | null; filename: string; outcome: string }> }>
  >;
};
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

test('media corpus: exact same-name copies, record-bound grants and account deletion fences', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-media-fences-'));
  let app: ElectronApplication | undefined;
  const rows = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const gmail = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.inspectionSummaries())
        .filter((s) => s.source === 'gmail')
        .map((s) => ({ id: s.accountId!, label: s.label, count: s.count, pending: s.pendingAttachments })),
    );
  const imageWidth = (page: Page, url: string) =>
    page.evaluate(
      (src) =>
        new Promise<number>((done) => {
          const image = new Image();
          image.onload = () => done(image.naturalWidth);
          image.onerror = () => done(0);
          image.src = src;
        }),
      url,
    );
  const videoLoads = (page: Page, url: string) =>
    page.evaluate(
      (src) =>
        new Promise<boolean>((done) => {
          const video = document.createElement('video');
          video.preload = 'metadata';
          video.muted = true;
          video.onloadedmetadata = () => done(true);
          video.onerror = () => done(false);
          setTimeout(() => done(false), 15_000);
          video.src = src;
        }),
      url,
    );
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await captureFinder(app);
    // The fixture user's mailbox holds the corpus only; the second mailbox holds the corpus beside its own 2 messages.
    await connectGoogleFixture(app, page, dir, ME, {
      backfillDays: 365,
      beforeSignIn: async () => {
        await clearFixtureMailbox(app!);
        await addGmailMessages(app!, mediaGmailMessages('user'), ME);
      },
    });
    await connectGoogleFixture(app, page, dir, WORK, {
      beforeSignIn: () => addGmailMessages(app!, mediaGmailMessages('work'), WORK),
    });
    await gmailImportComplete(page);
    await expect
      .poll(async () => (await gmail(page)).map((s) => [s.label, s.pending]).sort(), { timeout: 120_000 })
      .toEqual(
        [
          [ME, 0],
          [WORK, 0],
        ].sort(),
      );
    /** The files of each corpus message, in the order of its parts, keyed `<corpus id>-file-<n>`. */
    const byProvider = new Map<
      string,
      { id: string; record: string; state: string; path: string | null; account: string }
    >();
    for (const box of ['user', 'work'] as const)
      for (const message of acquisition.gmail[box])
        rows<{ id: string; record: string; state: string; path: string | null; account: string }>(
          `SELECT a.id, a.record_id record, d.state, d.relative_path path, d.account_id account
           FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id
           JOIN gmail_messages m ON m.record_id=a.record_id WHERE m.message_id=? ORDER BY a.rowid`,
          mediaGmailId(message.id),
        ).forEach((row, n) => byProvider.set(`${message.id}-file-${n}`, row));
    const copyName = new Map<string, string>();
    // Every declared file is acquired with its exact bytes. The one the source cannot supply has no browser
    // counterpart: the browser path reads a message and its files from one raw message (gmailMediaCorpus.ts).
    for (const box of ['user', 'work'] as const)
      for (const message of acquisition.gmail[box])
        for (const [n, declared] of message.attachments.entries()) {
          if (declared.file === null) continue;
          const row = byProvider.get(`${message.id}-file-${n}`);
          expect(row, `${message.id} ${declared.filename}`).toBeDefined();
          expect(row!.state, declared.file).toBe('downloaded');
          const bytes = readFileSync(join(dir, 'source-files', 'gmail', row!.path!));
          expect(sha(bytes), declared.file).toBe(sha(readFileSync(join(CORPUS, declared.file))));
          if (box === 'user') copyName.set(declared.file, basename(row!.path!));
        }
    expect(copyName.get('formats/pair-report-a.pdf')).not.toBe(copyName.get('formats/pair-report-b.pdf'));
    expect(copyName.get('formats/pair-photo-a.png')).not.toBe(copyName.get('formats/pair-photo-b.png'));

    // Reveal selects each same-name copy exactly.
    const media = acquisition.gmail.user[0]!;
    const pair = ['formats/pair-report-a.pdf', 'formats/pair-report-b.pdf'].map((file) =>
      byProvider.get(`${media.id}-file-${media.attachments.findIndex((a) => a.file === file)}`)!,
    );
    for (const [i, file] of pair.entries()) {
      await page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), file.id);
      const revealed = (await finderPaths(app)).at(-1)!;
      expect(sha(readFileSync(revealed))).toBe(
        sha(readFileSync(join(CORPUS, ['formats/pair-report-a.pdf', 'formats/pair-report-b.pdf'][i]!))),
      );
    }

    // Grants are bound to their own record: two concurrent manifests never cross accounts.
    const meRecord = pair[0]!.record;
    const workRecord = byProvider.get(`${acquisition.gmail.work[0]!.id}-file-0`)!.record;
    const [mine, theirs] = await page.evaluate(
      ([a, b]) => Promise.all([window.brief.contentMedia(a!), window.brief.contentMedia(b!)]),
      [meRecord, workRecord],
    );
    expect(mine?.recordId).toBe(meRecord);
    expect(theirs?.recordId).toBe(workRecord);
    expect(theirs!.attachments.map((a) => a.filename)).toEqual(['photo.png', 'clip.mp4', 'document.pdf']);
    const workImage = theirs!.attachments.find((a) => a.kind === 'image' && a.url)!.url!;
    expect(new Set(mine!.attachments.map((a) => a.url)).has(workImage)).toBe(false);
    expect(await imageWidth(page, workImage)).toBe(128);
    const workVideo = theirs!.attachments.find((a) => a.kind === 'video' && a.url)!.url!;

    // Delete the work account: its grant, manifest and file actions stop; the personal account keeps working.
    const work = (await gmail(page)).find((s) => s.label === WORK)!.id;
    const workFile = byProvider.get(`${acquisition.gmail.work[0]!.id}-file-0`)!;
    await page.evaluate(
      (id) => window.brief.disconnectConnector('gmail', { retention: 'delete', accountId: id }),
      work,
    );
    // Blink can reuse already-decoded pixels without a request, so challenge a resource of the same grant that was
    // never loaded: the work record's video.
    expect(await videoLoads(page, workVideo)).toBe(false);
    expect(await page.evaluate((id) => window.brief.contentMedia(id), workRecord)).toBeNull();
    await expect(page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), workFile.id)).rejects.toThrow();
    const again = await page.evaluate((id) => window.brief.contentMedia(id), meRecord);
    expect(await imageWidth(page, again!.attachments.find((a) => a.kind === 'image' && a.url)!.url!)).toBe(128);
    // Positive control for the probe above: the personal account's own clip still loads after the Delete.
    expect(await videoLoads(page, again!.attachments.find((a) => a.kind === 'video' && a.url)!.url!)).toBe(true);
    await page.evaluate((id) => window.brief.releaseContentMedia(id), again!.grantId);
    await page.evaluate((id) => window.brief.releaseContentMedia(id), mine!.grantId);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const shasUnder = (root: string, paths: Array<string | null>): Set<string> =>
  new Set(paths.filter((p): p is string => !!p).map((p) => sha(readFileSync(join(root, p)))));

for (const source of ['imessage', 'whatsapp'] as const) {
  test(`${source} media scenario acquires the declared corpus bytes`, async () => {
    test.skip(source === 'imessage' && process.platform !== 'darwin', 'iMessage acquisition is macOS-only');
    test.setTimeout(240_000);
    const dir = mkdtempSync(join(tmpdir(), 'brief-chat-media-'));
    let app: ElectronApplication | undefined;
    const all = <T>(sql: string): T[] => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).all() as T[];
      } finally {
        db.close();
      }
    };
    const declared = JSON.parse(readFileSync(join(CORPUS, 'acquisition.json'), 'utf8')) as {
      imessage: { attachments: Array<{ file: string | null }> };
      whatsapp: {
        chat: string;
        messages: Array<{
          id: string;
          type: string;
          file: string | null;
          filename: string | null;
          mime: string;
          days: number;
          outcome: string;
        }>;
      };
    };
    /**
     * The fixture WhatsApp Web draws images and documents only, and Brief does not download WhatsApp documents (the
     * page holds no bytes until the user starts the download): the browser path acquires the corpus's images.
     */
    const pageKinds = new Set(['image']);
    const expected = (files: Array<string | null>): string[] =>
      files.filter((f): f is string => !!f).map((f) => sha(readFileSync(join(CORPUS, f))));
    try {
      app = await electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        env: {
          ...process.env,
          BRIEF_IMESSAGE_FIXTURE: '1',
          IMSG_STUB_SCENARIO: 'media',
          IMSG_STUB_ATTACHMENTS_ROOT: CORPUS,
          IMSG_STUB_NOW: String(Date.now()),
          BRIEF_WHATSAPP_FIXTURE: '1',
        },
        timeout: 30_000,
      });
      const page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      if (source === 'imessage') {
        expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
      } else {
        // The corpus chat is in WhatsApp before the user links it: its images, the 40-day-old one expired.
        await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
        const running = app;
        await pairWhatsappFixture(running, dir, () => page.getByTestId('add-whatsapp-account').click(), {
          beforePairing: () =>
            running.evaluate(
              (_electron, o) =>
                (globalThis as unknown as WhatsappMediaControl).__briefBrowserFixture.whatsapp.addChat({
                  jid: '15550009999@c.us',
                  name: o.chat,
                  messages: o.messages.map((m) => ({
                    id: m.id,
                    at: Date.now() - m.days * 86_400_000 - 60_000,
                    senderName: o.chat,
                    kind: m.type,
                    media: {
                      mime: m.mime,
                      bytes: Buffer.from(m.base64, 'base64'),
                      ...(m.outcome === 'expired' ? { expired: true } : {}),
                    },
                  })),
                }),
              {
                chat: declared.whatsapp.chat,
                messages: declared.whatsapp.messages
                  .filter((m) => pageKinds.has(m.type) && m.file !== null)
                  .map((m) => ({ ...m, base64: readFileSync(join(CORPUS, m.file!)).toString('base64') })),
              },
            ),
        });
      }
      if (source === 'imessage') {
        const imessage = expected(declared.imessage.attachments.map((a) => a.file));
        await expect
          .poll(
            () =>
              [
                ...shasUnder(
                  join(dir, 'source-files', 'imessage'),
                  all<{ p: string | null }>(
                    "SELECT relative_path p FROM imessage_attachment_copies WHERE state='copied'",
                  ).map((r) => r.p),
                ),
              ].filter((s) => imessage.includes(s)).length,
            { timeout: 90_000, message: 'iMessage copies of the declared corpus files' },
          )
          .toBe(imessage.length);
      } else {
        const whatsapp = expected(
          declared.whatsapp.messages
            .filter((m) => m.outcome === 'acquired' && pageKinds.has(m.type))
            .map((m) => m.file),
        );
        await expect
          .poll(
            () =>
              [
                ...shasUnder(
                  join(dir, 'source-files', 'whatsapp'),
                  all<{ p: string | null }>(
                    "SELECT relative_path p FROM whatsapp_attachment_downloads WHERE state='downloaded'",
                  ).map((r) => r.p),
                ),
              ].filter((s) => whatsapp.includes(s)).length,
            { timeout: 90_000, message: 'WhatsApp downloads of the declared corpus files' },
          )
          .toBe(whatsapp.length);
      }
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// UAT R03-b: a download held open by the fixture WhatsApp Web when the account is deleted ends without a
// file, and the record's media cannot be granted afterwards.
test('WhatsApp: deleting the account during a held download leaves no file and no grant', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-chat-hang-'));
  let app: ElectronApplication | undefined;
  const one = <T>(sql: string): T | undefined => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get() as T | undefined;
    } finally {
      db.close();
    }
  };
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: {
        ...process.env,
        BRIEF_WHATSAPP_FIXTURE: '1',
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
    const running = app;
    const holdMedia = (on: boolean) =>
      running.evaluate(
        (_electron, value) =>
          (globalThis as unknown as WhatsappMediaControl).__briefBrowserFixture.whatsapp.holdMedia(value),
        on,
      );
    await pairWhatsappFixture(running, dir, () => page.getByTestId('add-whatsapp-account').click(), {
      beforePairing: () => holdMedia(true),
    });
    // The media messages are imported and their downloads are held open, never completed.
    await expect
      .poll(
        () =>
          one<{ n: number }>(
            "SELECT count(*) n FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id WHERE d.state<>'downloaded'",
          )?.n ?? 0,
        { timeout: 90_000, message: 'held WhatsApp downloads' },
      )
      .toBeGreaterThan(0);
    const held = one<{ record: string; account: string }>(
      "SELECT a.record_id record, d.account_id account FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id WHERE d.state<>'downloaded' LIMIT 1",
    )!;
    expect(
      one<{ n: number }>("SELECT count(*) n FROM whatsapp_attachment_downloads WHERE state='downloaded'")?.n ?? 0,
    ).toBe(0);
    await page.evaluate(
      (id) => window.brief.disconnectConnector('whatsapp', { retention: 'delete', accountId: id }),
      held.account,
    );
    await expect
      .poll(() => one<{ n: number }>('SELECT count(*) n FROM whatsapp_attachment_downloads')?.n ?? 0, {
        timeout: 60_000,
      })
      .toBe(0);
    expect(await page.evaluate((id) => window.brief.contentMedia(id), held.record)).toBeNull();
    // The held download answers now; the deleted account takes no file from it.
    await holdMedia(false);
    await page.waitForTimeout(3_000);
    // The fixture WhatsApp Web's own photo (Family, FAM2).
    const corpus = new Set([sha(Buffer.from('fixture-png-bytes'))]);
    const leftovers = (root: string): string[] => {
      try {
        return readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => join(e.parentPath, e.name))
          .filter((path) => corpus.has(sha(readFileSync(path))));
      } catch {
        return [];
      }
    };
    expect(leftovers(join(dir, 'source-files', 'whatsapp'))).toEqual([]);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
