/**
 * iCloud Mail through the browser client (add-browser-session-sources task 10.2): the client on the fixture iCloud
 * Mail app, and the Mail driver's folder walk, read state, deletion authority and file pass through it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { mailControlGeneration } from '../../../db/apple/appleMailAccounts';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { createIcloudSessionFixture } from '../../../shared/node/browser-session/testing/icloudFixture';
import { runAppleMailSource } from '../../../main/appleMailSourceDriver';
import { SourceItemError } from '../../../source/itemErrors';
import { createIcloudMailBrowserClient, ICLOUD_MAIL_CALLS, vanishedUids } from './client';
import { createMailWebFixture, type MailWebFixture } from './__fixtures__/mailWeb';

const ME = 'ada@icloud.example';
const NOW = Date.UTC(2026, 11, 6, 12);
const DAY = 86_400_000;
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let mail: MailWebFixture;
let signedIn: string | null;
let page: Page;
let dir: string;
let db: Db;

beforeAll(async () => {
  const session = createIcloudSessionFixture({ account: () => signedIn });
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => (await session.route(request)) ?? mail.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-icloud-mail-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  signedIn = ME;
  mail = createMailWebFixture();
  mail.add({
    folder: 'INBOX',
    subject: 'Unread note',
    from: 'Dee <dee@example.com>',
    to: [ME],
    receivedAt: NOW - DAY,
    html: '<p>Hello <b>there</b></p>',
    text: 'Hello there',
  });
  mail.add({
    folder: 'INBOX',
    subject: 'Read note',
    from: 'eve@example.com',
    to: [ME],
    receivedAt: NOW - 2 * DAY,
    text: 'Plain body',
    seen: true,
    attachment: { name: 'a.txt', type: 'text/plain', bytes: Buffer.from('attached \xff bytes', 'latin1') },
  });
  mail.add({
    folder: 'INBOX',
    subject: 'Too old',
    from: 'old@example.com',
    to: [ME],
    receivedAt: NOW - 400 * DAY,
    text: 'old',
    seen: true,
  });
  mail.add({
    folder: 'Sent Messages',
    subject: 'Sent one',
    from: ME,
    to: ['dee@example.com'],
    receivedAt: NOW - 3 * DAY,
    text: 'sent',
    seen: true,
  });
  mail.add({
    folder: 'Drafts',
    subject: 'Draft one',
    from: ME,
    to: ['dee@example.com'],
    receivedAt: NOW - 4 * DAY,
    text: 'draft',
    seen: true,
  });
  mail.add({
    folder: 'Junk',
    subject: 'Junk one',
    from: 'spam@example.com',
    to: [ME],
    receivedAt: NOW - DAY,
    text: 'junk',
  });
  page = (await browser.newPage()).page;
  dir = mkdtempSync(join(tmpdir(), 'brief-icloud-mail-db-'));
  db = open(join(dir, 'brief.db'));
  return async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

const run = (activate: boolean, extra: object = {}) =>
  runAppleMailSource(db, {
    client: createIcloudMailBrowserClient(page, {
      origins: server.origins('apple'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: ME,
    }),
    activate,
    controlGeneration: mailControlGeneration(db),
    days: 365,
    workDomains: [],
    filesRoot: join(dir, 'files'),
    signal: new AbortController().signal,
    now: () => NOW,
    ...extra,
  });
const live = () =>
  db
    .prepare(
      "SELECT m.title,m.read,m.body_format fmt,m.body_status status,m.mailbox_key box FROM apple_mail_messages m JOIN source_records r ON r.id=m.record_id WHERE r.state='live' ORDER BY m.title",
    )
    .all() as Array<{ title: string; read: number; fmt: string; status: string; box: string }>;

describe('iCloud Mail browser client', () => {
  it('imports the window of every folder but Junk and Trash, and leaves an unread message unread', async () => {
    const unseen = mail.unseen();
    await run(true);
    expect(live().map((m) => m.title)).toEqual(['Draft one', 'Read note', 'Sent one', 'Unread note']);
    const unread = live().find((m) => m.title === 'Unread note')!;
    expect(unread).toMatchObject({ read: 0, fmt: 'html', status: 'ok' });
    expect(unread.box).toBe(`imap://${encodeURIComponent(ME)}/INBOX`);
    expect(mail.unseen()).toBe(unseen);
    expect(mail.message('INBOX', 1)?.seen).toBeFalsy();
    for (const call of mail.calls()) expect(ICLOUD_MAIL_CALLS).toContain(call);
  });

  it('reads an attachment part with "do not mark as read" into its private copy', async () => {
    await run(true);
    const file = db
      .prepare(
        "SELECT d.relative_path p,d.state s FROM apple_mail_attachment_downloads d JOIN apple_mail_attachments a ON a.id=d.attachment_id WHERE a.filename='a.txt'",
      )
      .get() as { p: string; s: string };
    expect(file.s).toBe('downloaded');
    expect(readFileSync(join(dir, 'files', file.p)).toString('latin1')).toBe('attached \xff bytes');
  });

  it('downloads no part of an unread message and leaves its attachment for later', async () => {
    mail.add({
      folder: 'INBOX',
      subject: 'Unread file',
      from: 'dee@example.com',
      to: [ME],
      receivedAt: NOW - 5 * DAY,
      text: 'see file',
      attachment: { name: 'b.bin', type: 'application/octet-stream', bytes: Buffer.from([1, 2, 255]) },
    });
    const unseen = mail.unseen();
    await run(true);
    const state = db
      .prepare(
        "SELECT d.state s FROM apple_mail_attachment_downloads d JOIN apple_mail_attachments a ON a.id=d.attachment_id WHERE a.filename='b.bin'",
      )
      .pluck()
      .get();
    expect(state).toBe('not-downloaded');
    expect(mail.downloads().every((d) => d.seen)).toBe(true);
    expect(mail.unseen()).toBe(unseen);
  });

  it('reads a draft from its header block when the thread read gives no metadata', async () => {
    await run(true);
    const draft = db.prepare("SELECT title,body FROM apple_mail_messages WHERE title='Draft one'").get();
    expect(draft).toEqual({ title: 'Draft one', body: 'draft' });
  });

  // Value: protects=a listed message that the thread read leaves out is stored, or set aside and tried again, never
  // lost in silence; fails_when=the walk drops a message that neither read gives and moves past it; why_new=real-account
  // check 2026-12-09 (`thread_without_meta: 3`); seam=runAppleMailSource on the fixture iCloud Mail service
  it('stores an inbox message that its thread read leaves out, and sets aside one that no read gives', async () => {
    mail.setMessageFault('INBOX', 1, 'not-in-thread');
    mail.setMessageFault('INBOX', 2, 'missing');
    await run(true);
    expect(live().map((m) => m.title)).toEqual(['Draft one', 'Sent one', 'Unread note']);
    const aside = () =>
      db.prepare('SELECT kind,item_key k,container_key c,reason_code code FROM source_set_aside_items').all();
    expect(aside()).toEqual([{ kind: 'message', k: 'INBOX:1000:2', c: 'INBOX', code: 'apple-mail-message-missing' }]);
    // Once iCloud gives it, the retry of the next due run stores it and takes it off the list.
    mail.heal();
    await run(false, { now: () => NOW + 2 * 3_600_000 });
    expect(live().map((m) => m.title)).toEqual(['Draft one', 'Read note', 'Sent one', 'Unread note']);
    expect(aside()).toEqual([]);
  });

  it('removes a held message only on the folder VANISHED event, and keeps one absent from a listing', async () => {
    await run(true);
    // A message no listing shows (moved out of the window by a clock change) stays.
    await run(false, { now: () => NOW + 400 * DAY });
    expect(live()).toHaveLength(4);
    mail.remove('INBOX', 2);
    await run(false);
    expect(live().map((m) => m.title)).toEqual(['Draft one', 'Sent one', 'Unread note']);
  });

  it('stores a read-state change made at the provider without reading the body again', async () => {
    await run(true);
    const before = mail.calls().filter((c) => c.endsWith('/message/get')).length;
    mail.setSeen('INBOX', 1, true);
    await run(false);
    expect(live().find((m) => m.title === 'Unread note')?.read).toBe(1);
    expect(mail.calls().filter((c) => c.endsWith('/message/get')).length).toBe(before);
  });

  it('a list answer of another form stores nothing and removes nothing', async () => {
    await run(true);
    mail.breakList();
    await expect(run(false)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(live()).toHaveLength(4);
  });

  it('fails 1 part that the raw message does not hold as that part, not as a changed page (11.4)', async () => {
    const client = createIcloudMailBrowserClient(page, {
      origins: server.origins('apple'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: ME,
    });
    // The read message 2 of INBOX holds parts 1 and 2; it has no part 9.
    expect((await client.partBytes('INBOX', 2, '2')).toString('latin1')).toBe('attached \xff bytes');
    const error = await client.partBytes('INBOX', 2, '9').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SourceItemError);
    expect(error).toMatchObject({ code: 'apple-mail-part-missing', itemKind: 'attachment' });
  });

  it('refuses another signed-in Apple Account as a lost session', async () => {
    signedIn = 'other@icloud.example';
    await expect(run(true)).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(live()).toEqual([]);
  });

  it('reads the UIDs of VANISHED events', () => {
    expect(vanishedUids(['* VANISHED 3:5,9', '* 2 FETCH (UID 2 FLAGS (\\Seen))', '* VANISHED (EARLIER) 12'])).toEqual([
      3, 4, 5, 9, 12,
    ]);
  });
});
