/**
 * iCloud Mail writes through the browser writer (add-browser-session-sources task 10.4, D6): a draft save read back from
 * the stored draft, a send with the recipient read-back and the confirmation in Sent Messages, a reply, and the
 * "uncertain never retries" rule.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { createIcloudSessionFixture } from '../../../shared/node/browser-session/testing/icloudFixture';
import { createIcloudMailBrowserWriter } from './writer';
import { createMailWebFixture, type MailWebFixture } from './__fixtures__/mailWeb';
import { readStoredMessage } from './storedMessage';

const ME = 'ada@icloud.example';
const DEE = 'dee@example.com';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let mail: MailWebFixture;
let page: Page;
let state: BrowserAccountState;
/** The write path (`savedraft`, `draft/send`) that the server never answers, and the requests it held. */
let hangOn: string | null = null;
const held: Array<{ path: string; closed: boolean }> = [];

/** A request that the server never answers: it ends only when the client closes it. */
function hang(path: string, closed: AbortSignal | undefined): Promise<undefined> {
  const seen = { path, closed: false };
  held.push(seen);
  return new Promise((resolve) => {
    const done = (): void => {
      seen.closed = true;
      resolve(undefined);
    };
    if (closed?.aborted) done();
    else closed?.addEventListener('abort', done, { once: true });
  });
}

beforeAll(async () => {
  const session = createIcloudSessionFixture({ account: () => ME });
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => {
      const own = await session.route(request);
      if (own) return own;
      const path = new URL(request.path, 'http://fixture.invalid').pathname;
      if (hangOn && path.endsWith(hangOn)) return hang(path, request.closed);
      return mail.route(request);
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-icloud-writer-'));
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
  mail = createMailWebFixture({ from: ME });
  mail.add({ folder: 'INBOX', subject: 'Unread', from: DEE, to: [ME], receivedAt: Date.now() - 60_000, text: 'x' });
  state = 'connected';
  hangOn = null;
  held.length = 0;
  page = (await browser.newPage()).page;
  return async () => void (await page.close().catch(() => undefined));
});

const writer = (confirmTimeoutMs = 5_000, callTimeoutMs?: number) =>
  createIcloudMailBrowserWriter(page, {
    ...(callTimeoutMs === undefined ? {} : { callTimeoutMs }),
    origins: server.origins('apple'),
    account: ME,
    clock: systemClock,
    signal: new AbortController().signal,
    confirmTimeoutMs,
    sessionState: () => state,
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
  });
const fields = (to: string[], subject = 'Brief check') => ({
  to,
  cc: [],
  bcc: [],
  subject,
  text: 'A message of the Brief check.',
  html: '<p>A message of the Brief check.</p>',
});

describe('iCloud Mail browser writer', () => {
  it('saves a draft that the stored draft reads back, and a new version replaces it', async () => {
    const w = writer();
    const first = await w.saveDraft(fields([DEE]));
    expect(await w.draft(first.uid)).toMatchObject({ to: [DEE], cc: [], bcc: [], subject: 'Brief check' });
    const second = await w.saveDraft(fields([DEE], 'Brief check 2'), { replaces: first.uid });
    expect(await w.draft(first.uid)).toBeNull();
    expect((await w.draft(second.uid))?.subject).toBe('Brief check 2');
  });

  it('sends once after the read-back and confirms the message in Sent Messages, leaving unread mail unread', async () => {
    const w = writer();
    const unread = await w.unread();
    const { uid } = await w.saveDraft(fields([DEE]));
    const sent = await w.send(uid, { to: [DEE], cc: [], bcc: [] });
    expect(sent.outcome).toEqual({ kind: 'sent-confirmed' });
    expect(sent.sentUid).not.toBeNull();
    expect(mail.writes().filter((c) => c === 'draft/send')).toHaveLength(1);
    expect(await w.unread()).toBe(unread);
    // A reply to the sent message.
    const reply = await w.saveDraft(fields([DEE], 'Re: Brief check'), {
      reply: { folder: 'Sent Messages', uid: sent.sentUid!, messageId: null },
    });
    expect((await w.send(reply.uid, { to: [DEE], cc: [], bcc: [] })).outcome.kind).toBe('sent-confirmed');
  });

  it('sends nothing when the stored draft has another recipient', async () => {
    const w = writer();
    const { uid } = await w.saveDraft(fields([DEE, 'eve@example.com']));
    const sent = await w.send(uid, { to: [DEE], cc: [], bcc: [] });
    expect(sent.outcome).toEqual({ kind: 'not-sent', reason: 'extra-recipient' });
    expect(mail.writes()).not.toContain('draft/send');
  });

  it('sends nothing while the session needs a sign-in', async () => {
    state = 'sign-in-needed';
    const w = writer();
    const { uid } = await w.saveDraft(fields([DEE]));
    expect((await w.send(uid, { to: [DEE], cc: [], bcc: [] })).outcome).toEqual({
      kind: 'not-sent',
      reason: 'sign-in-needed',
    });
    expect(mail.writes()).not.toContain('draft/send');
  });

  it('saves a draft with a file whose stored bytes are exact, and discards only its own draft', async () => {
    const w = writer();
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x80, 0x0a, 0x7f, 0xfe]);
    const part = await w.uploadFile({ name: 'check.bin', mimeType: 'application/octet-stream', bytes });
    expect(part.size).toBe(bytes.length);
    const { uid } = await w.saveDraft({ ...fields([DEE]), attachments: [part] });
    const raw = await w.raw(uid);
    expect(raw).not.toBeNull();
    const stored = readStoredMessage(raw!);
    expect(stored.to).toEqual([DEE]);
    expect(stored.files.map((f) => [f.name, f.size, f.bytes.equals(bytes)])).toEqual([
      ['check.bin', bytes.length, true],
    ]);
    expect(mail.unseen()).toBe(1);
    // Discard moves the draft to Deleted Messages, recoverable; another draft stays.
    const other = await w.saveDraft(fields([DEE], 'Other'));
    expect(await w.discard(uid)).toBe('discarded');
    expect(await w.raw(uid)).toBeNull();
    expect(mail.messages('Deleted Messages')).toHaveLength(1);
    expect(await w.draft(other.uid)).not.toBeNull();
    expect(await w.discard(uid)).toBe('gone');
  });

  it('refuses to discard a draft whose thread holds another draft', async () => {
    const w = writer();
    const { uid } = await w.saveDraft(fields([DEE]));
    const mine = mail.message('Drafts', uid)!;
    mail.add({
      folder: 'Drafts',
      subject: 'Not Brief',
      from: ME,
      to: [DEE],
      receivedAt: Date.now(),
      text: 'x',
      seen: true,
      threadId: `thread-${mine.uid}`,
    });
    mine.threadId = `thread-${mine.uid}`;
    expect(await w.discard(uid)).toBe('not-alone');
    expect(mail.messages('Drafts')).toHaveLength(2);
    expect(mail.writes()).not.toContain('thread/move');
  });

  it('a send that Sent Messages never shows is unknown and is not sent again', async () => {
    mail.deliverSends(false);
    const w = writer(1_500);
    const { uid } = await w.saveDraft(fields([DEE]));
    expect((await w.send(uid, { to: [DEE], cc: [], bcc: [] })).outcome).toEqual({ kind: 'unknown' });
    expect(mail.writes().filter((c) => c === 'draft/send')).toHaveLength(1);
  });

  it('confirms a send only by the exact Message-ID of its draft (review 14.1, finding 6)', async () => {
    mail.deliverSends(false);
    // An earlier message in Sent Messages with the same Subject and To, sent a minute ago, is not this send.
    mail.add({
      folder: 'Sent Messages',
      subject: 'Brief check',
      from: ME,
      to: [DEE],
      receivedAt: Date.now() - 60_000,
      text: 'An earlier message.',
      seen: true,
      messageId: '<earlier@fixture.example>',
    });
    const w = writer(1_500);
    const { uid } = await w.saveDraft(fields([DEE]));
    const sent = await w.send(uid, { to: [DEE], cc: [], bcc: [] });
    expect(sent.outcome).toEqual({ kind: 'unknown' });
    expect(sent.sentUid).toBeNull();
    expect(mail.writes().filter((c) => c === 'draft/send')).toHaveLength(1);
  });

  it('reports a sign-in-needed answer to the save request as an uncertain write (review 14.1, finding 11)', async () => {
    mail.signOutAfterNextSave();
    const error = await writer()
      .saveDraft(fields([DEE]))
      .catch((e: unknown) => e);
    // The request reached iCloud Mail: a draft can exist, so the error is not a sign-in before the write.
    expect((error as Error).name).toBe('IcloudWriteUncertainError');
    expect(mail.messages('Drafts')).toHaveLength(1);
  });

  // Value: protects=a draft save whose answer never comes ends at the call's time limit as an uncertain write, never as not sent, and is not repeated; fails_when=the save waits for ever, is retried, or gives an error that reads as a write that did not start; why_new=second review pass 2026-12-07 (open row "Shared in-page calls (iCloud)"); seam=none
  it('reports a save that never answers as an uncertain write, after 1 request', async () => {
    hangOn = '/message/savedraft';
    const started = Date.now();
    const error = await writer(5_000, 300)
      .saveDraft(fields([DEE]))
      .catch((e: unknown) => e);
    expect((error as Error).name).toBe('IcloudWriteUncertainError');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(held.map((h) => h.path)).toEqual(['/mailws2/v1/message/savedraft']);
    await expect.poll(() => held[0]?.closed, { timeout: 5_000 }).toBe(true);
  }, 30_000);

  // Value: protects=a send whose dispatch never answers is unknown and is not sent again; fails_when=the send waits for the dispatch limit of runWriteStep only, or dispatches twice; why_new=second review pass 2026-12-07; seam=none
  it('reports a send that never answers as unknown, after 1 dispatch', async () => {
    mail.deliverSends(false);
    const w = writer(1_500, 300);
    const { uid } = await w.saveDraft(fields([DEE]));
    hangOn = '/draft/send';
    const started = Date.now();
    expect((await w.send(uid, { to: [DEE], cc: [], bcc: [] })).outcome).toEqual({ kind: 'unknown' });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(held.map((h) => h.path)).toEqual(['/mailws2/v1/draft/send']);
  }, 30_000);
});
