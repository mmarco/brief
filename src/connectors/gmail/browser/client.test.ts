import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
  type FixtureRoute,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { mapGmailSource } from '../source-mapper';
import { GmailSourceAbsentError } from '../source-client';
import { assertGmailReadCall, createGmailBrowserClient, GMAIL_READ_CALLS, isGmailReadCall } from './client';
import { rawVerdict } from './app';
import { gmailLabelIds, hexOfSyncId, parseSyncListPage, parseSyncThreadList, syncThreadIdOfHex } from './shapes';
import {
  createGmailWebFixture,
  FIXTURE_PDF_BYTES,
  rawMessage,
  secondGmailWebMailbox,
  type GmailWebFixture,
  type GmailWebMessage,
} from './__fixtures__/gmailWeb';

const EMAIL = 'fixture-user@gmail.com';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: GmailWebFixture;
let page: Page;

/** Replaces the single fixture mailbox for a test, as a profile with several Google accounts does. */
let dispatch: FixtureRoute | null = null;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => (dispatch ?? fixture.route)(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gmail-browser-'));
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
  dispatch = null;
  fixture = createGmailWebFixture({ email: EMAIL });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

function client(o: { observeTimeoutMs?: number; pageSize?: number } = {}) {
  return createGmailBrowserClient(page, {
    origins: server.origins('google'),
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal: new AbortController().signal,
    account: EMAIL,
    ...o,
  });
}

describe('Gmail browser client: profile, list and raw message (D5, D5a)', () => {
  it('keeps an idle page without a sync request eligible for retry', async () => {
    dispatch = () => ({ status: 200, type: 'text/html', body: '<html>Starting</html>' });
    await expect(client({ observeTimeoutMs: 500 }).getProfile()).rejects.toMatchObject({ code: 'source-check-failed' });
  });
  it('reads the profile from the signed-in page', async () => {
    const profile = await client().getProfile();
    expect(profile.emailAddress).toBe(EMAIL);
    expect(profile.historyId).toMatch(/^\d+$/);
  });

  it('lists message ids for a search and pages with the returned token', async () => {
    const c = client();
    const all = await c.listSourceMessages('-in:spam -in:trash');
    expect(new Set(all.ids)).toEqual(
      new Set(['18c0000000000001', '18c0000000000002', '18c0000000000003', '18c0000000000004']),
    );
    const muted = await c.listSourceMessages('is:muted');
    expect(muted.ids).toEqual(['18c0000000000004']);
  });

  it('returns a raw message that the payload validator accepts and the MIME parser reads', async () => {
    const c = client();
    const message = await c.getSourceMessage('18c0000000000002');
    expect(message.id).toBe('18c0000000000002');
    expect(message.threadId).toBe('18c0000000000002');
    expect(message.labelIds).toEqual(['INBOX']);
    const mapped = mapGmailSource(message, {
      selfEmail: EMAIL,
      workDomains: [],
      ownAddresses: [],
      personalAddresses: [],
    });
    expect(mapped.title).toBe('Quarterly report');
    expect(mapped.bodyStatus).toBe('ok');
    expect(mapped.body).toContain('<b>attached</b>');
    expect(mapped.attachments).toHaveLength(1);
    expect(mapped.attachments[0]).toMatchObject({ filename: 'report.pdf', size: FIXTURE_PDF_BYTES.length });
    expect(mapped.participants.map((p) => `${p.role}:${p.value}`)).toEqual(
      expect.arrayContaining(['sender:ben@example.org', 'to:fixture-user@gmail.com', 'cc:cy@example.org']),
    );
  });

  it('reads an unread message without marking it read or changing provider state', async () => {
    const c = client();
    await c.listSourceMessages('in:inbox');
    await c.getSourceMessage('18c0000000000001');
    expect(fixture.labels('18c0000000000001')).toContain('UNREAD');
    expect(fixture.stateChanges()).toBe(0);
    for (const call of fixture.calls()) expect(isGmailReadCall(call.split(' ')[0]!, call.split(' ')[1]!)).toBe(true);
  });

  it('refuses a call outside GMAIL_READ_CALLS', () => {
    expect(GMAIL_READ_CALLS.length).toBeGreaterThan(0);
    expect(() => assertGmailReadCall('POST', '/sync/u/0/i/s')).toThrow();
    expect(() => assertGmailReadCall('POST', '/mail/u/0/?act=sm')).toThrow();
    expect(() => assertGmailReadCall('POST', '/sync/u/0/i/bv')).not.toThrow();
    expect(isGmailReadCall('GET', '/mail/u/0/?ui=2&ik=abc&view=att&th=18c&attid=0&disp=comp&safe=1&zw')).toBe(true);
    expect(isGmailReadCall('GET', '/mail/u/0/?view=om&th=18c')).toBe(false);
    expect(isGmailReadCall('GET', '/')).toBe(true);
    expect(isGmailReadCall('GET', '/mail/?ui=2&view=att')).toBe(false);
  });

  it('throws BrowserSignInNeededError on a signed-out page', async () => {
    fixture.setSignedIn(false);
    await expect(client().getProfile()).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('throws BrowserSignInNeededError when a data call is refused for authentication', async () => {
    const c = client();
    await c.getProfile();
    fixture.setSignedIn(false);
    await expect(c.listSourceMessages('in:inbox')).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('isolates malformed details for the requested message or thread and rejects a changed list or page', async () => {
    fixture.setMalformed('list');
    await expect(client().listSourceMessages('in:inbox')).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // The detail call reads the facts of a message without a Message-ID; a search finds the others.
    fixture.add({
      ...fixture.message('18c0000000000002')!,
      id: '18c00000000000a1',
      threadId: '18c00000000000a1',
      raw: 'Subject: no id\r\n\r\nbody',
    });
    fixture.setMalformed('detail');
    for (const [read, itemKind] of [
      [client().getSourceMessage, 'message'],
      [client().listSourceThread, 'thread'],
    ] as const) {
      await expect(read!('18c00000000000a1')).rejects.toMatchObject({
        code: 'gmail-message-unreadable',
        itemKind,
        itemKey: '18c00000000000a1',
      });
    }
    fixture.setMalformed('list');
    await expect(client().getSourceMessage('18c0000000000001')).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // A raw message that is not a message is a fault of that 1 message (make-source-imports-resilient 4.2).
    fixture.setMalformed('raw');
    await expect(client().getSourceMessage('18c0000000000001')).rejects.toMatchObject({
      name: 'SourceItemError',
      code: 'gmail-message-unreadable',
      itemKind: 'message',
      itemKey: '18c0000000000001',
    });
    fixture.setMalformed('globals');
    await expect(client({ observeTimeoutMs: 2_000 }).getProfile()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
  });
});

describe('Gmail browser client: faults of 1 message (make-source-imports-resilient 4.2)', () => {
  const FRIDAY = '18c0000000000001';

  it('refreshes labels for a retained message after its cached metadata becomes stale', async () => {
    const c = client();
    const before = await c.getSourceMessage(FRIDAY);
    const message = fixture.message(FRIDAY)!;
    fixture.add({ ...message, labelIds: ['INBOX'] });
    const after = await c.getSourceMessage(FRIDAY, true);
    expect(after.labelIds).toEqual(['INBOX']);
    expect(before.labelIds).not.toEqual(after.labelIds);
  });

  it('classifies a null raw fetch as transport failure with no HTTP status', async () => {
    const c = client();
    await c.getProfile();
    const evaluate = page.evaluate.bind(page);
    const spy = vi
      .spyOn(page, 'evaluate')
      .mockImplementation(((fn: Parameters<Page['evaluate']>[0], arg: unknown) =>
        typeof arg === 'string' && arg.includes('view=att')
          ? Promise.resolve({ failureClass: 'fetch' })
          : evaluate(fn, arg)) as Page['evaluate']);
    try {
      await expect(c.getSourceMessage(FRIDAY)).rejects.toMatchObject({
        name: 'GmailApiError',
        status: 0,
        failureClass: 'fetch',
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps a cancelled raw page distinct from a transport failure', async () => {
    const controller = new AbortController();
    const c = createGmailBrowserClient(page, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: controller.signal,
      account: EMAIL,
    });
    await c.getProfile();
    const evaluate = page.evaluate.bind(page);
    const spy = vi.spyOn(page, 'evaluate').mockImplementation(((fn: Parameters<Page['evaluate']>[0], arg: unknown) => {
      if (typeof arg === 'string' && arg.includes('view=att')) {
        controller.abort();
        return Promise.resolve({ failureClass: 'page' });
      }
      return evaluate(fn, arg);
    }) as Page['evaluate']);
    try {
      await expect(c.getSourceMessage(FRIDAY)).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      spy.mockRestore();
    }
  });

  it('gives an item error for a raw download of HTML, of 503 for ever, or of a MIME tree that is too deep', async () => {
    fixture.setMessageFault(FRIDAY, 'html');
    await expect(client().getSourceMessage(FRIDAY)).rejects.toMatchObject({ code: 'gmail-message-unreadable' });
    fixture.setMessageFault(FRIDAY, 'server-error');
    await expect(client().getSourceMessage(FRIDAY)).rejects.toMatchObject({
      name: 'SourceItemError',
      code: 'gmail-message-unavailable',
      itemKey: FRIDAY,
    });
    let deep = 'Content-Type: text/plain\r\n\r\nbody';
    for (let i = 0; i < 22; i++)
      deep = `Content-Type: multipart/mixed; boundary="b${i}"\r\n\r\n--b${i}\r\n${deep}\r\n--b${i}--\r\n`;
    fixture.add({
      ...fixture.message('18c0000000000002')!,
      id: '18c00000000000b1',
      threadId: '18c00000000000b1',
      raw: `Subject: deep\r\nMessage-ID: <deep@fixture.example>\r\n${deep}`,
    });
    await expect(client().getSourceMessage('18c00000000000b1')).rejects.toMatchObject({
      name: 'SourceItemError',
      code: 'gmail-mime-complexity',
    });
  });

  it('lists the other messages of a page and names the message whose list entry has another form', async () => {
    fixture.setMessageFault(FRIDAY, 'list-entry');
    const c = client();
    const page = await c.listSourceMessages('-in:spam -in:trash');
    expect(page.bad).toEqual([FRIDAY]);
    expect(page.ids).not.toContain(FRIDAY);
    expect(page.ids).toHaveLength(3);
    // A read of the message by id finds the same entry: a fault of the message, not its absence.
    await expect(client().getSourceMessage(FRIDAY)).rejects.toMatchObject({ code: 'gmail-message-unreadable' });
    // The mute read keeps the held mutes when a page has an entry of another form.
    await expect(c.readMutedThreadPage(null)).resolves.toMatchObject({ complete: true });
    fixture.setMessageFault('18c0000000000004', 'list-entry');
    await expect(c.readMutedThreadPage(null)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // The strict parse of the writers still refuses the page.
    expect(() => parseSyncListPage([0, null, [[{ 3: 'thread-f:1' }, 0]]])).toThrow(BrowserNeedsUpdateError);
  });

  it('reads a raw answer from another host as a fault of the message, and a sign-in page as a lost sign-in', () => {
    const app = 'https://mail.google.com';
    const signIn = 'https://accounts.google.com';
    const answer = (url: string, status = 200, type = 'message/rfc822') =>
      rawVerdict({ url, status, type }, app, signIn);
    expect(answer(`${app}/mail/u/0/?view=att`)).toBe('ok');
    expect(answer('https://mail-attachment.googleusercontent.com/x')).toBe('ok');
    expect(answer('https://elsewhere.example/x')).toBe('unreadable');
    expect(answer(`${signIn}/signin`)).toBe('sign-in-needed');
    expect(answer(`${app}/x`, 401)).toBe('sign-in-needed');
    expect(answer(`${app}/x`, 200, 'text/html; charset=utf-8')).toBe('unreadable');
    expect(answer(`${app}/x`, 403)).toBe('unreadable');
    expect(answer(`${app}/x`, 404)).toBe('absent');
    expect(answer(`${app}/x`, 429)).toBe('throttled');
    expect(answer(`${app}/x`, 503)).toBe('retry');
  });

  it('keeps the page session header out of every error message', async () => {
    fixture.setMalformed('list');
    const error = await client()
      .listSourceMessages('in:inbox')
      .catch((e: unknown) => e as Error);
    expect(String((error as Error).message)).not.toMatch(/xsrf-/);
  });
});

describe('Gmail browser client: the sync call forms of the real web app (2026-12-06)', () => {
  it('reuses the list call of the app and walks pages by page number, with no gap and no repeat', async () => {
    const c = client({ pageSize: 1 });
    const pages: string[][] = [];
    let token: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await c.listSourceMessages('-in:spam -in:trash', token);
      pages.push(page.ids);
      if (!page.nextPageToken) break;
      expect(page.nextPageToken).toBe(String(i + 1));
      token = page.nextPageToken;
    }
    // 3 threads: 1 for each page, then an empty page ends the walk.
    expect(pages).toEqual([['18c0000000000001'], ['18c0000000000002', '18c0000000000003'], ['18c0000000000004'], []]);
    // The app made its list call once, on the search route, and the client called it again for each page.
    expect(fixture.calls().filter((call) => call === 'POST /sync/u/0/i/bv')).toHaveLength(5);
    expect(fixture.stateChanges()).toBe(0);
  });

  it('maps the sync labels to the Gmail API labels and keeps a user label', async () => {
    const c = client();
    await c.listSourceMessages('-in:spam -in:trash');
    expect((await c.getSourceMessage('18c0000000000001')).labelIds).toEqual(['INBOX', 'UNREAD']);
    // The mute mark (`^g`) has no Gmail API label.
    expect((await c.getSourceMessage('18c0000000000004')).labelIds).toEqual(['INBOX']);
    expect(gmailLabelIds(['^all', '^i', '^u', '^io_unim', '^smartlabel_promo', 'Label_7'])).toEqual([
      'INBOX',
      'UNREAD',
      'CATEGORY_PROMOTIONS',
      'Label_7',
    ]);
  });

  it('reads a message that it did not list through a search for its Message-ID, with the same facts as a list', async () => {
    const listed = client();
    await listed.listSourceMessages('-in:spam -in:trash');
    for (const id of ['18c0000000000002', '18c0000000000003']) {
      const alone = await client().getSourceMessage(id);
      expect(alone).toEqual(await listed.getSourceMessage(id));
    }
  });

  it('falls back to the detail call of the thread that a message without a Message-ID started', async () => {
    fixture.add({
      ...fixture.message('18c0000000000002')!,
      id: '18c00000000000a1',
      threadId: '18c00000000000a1',
      raw: 'Subject: no id\r\n\r\nbody',
    });
    expect((await client().getSourceMessage('18c00000000000a1')).threadId).toBe('18c00000000000a1');
    fixture.hide('18c00000000000a1', 'all');
    await expect(client().getSourceMessage('18c00000000000a1')).rejects.toBeInstanceOf(GmailSourceAbsentError);
  });

  it('converts between sync ids and hex ids', () => {
    expect(hexOfSyncId(`msg-f:${BigInt('0x18c0000000000002').toString(10)}`)).toBe('18c0000000000002');
    expect(syncThreadIdOfHex('18c0000000000002')).toBe(`thread-f:${BigInt('0x18c0000000000002').toString(10)}`);
    expect(hexOfSyncId('msg-a:r-123')).toBeNull();
    expect(syncThreadIdOfHex('not-hex')).toBeNull();
  });

  it('takes an empty list and refuses a message whose hex id does not match its sync id', () => {
    expect(parseSyncThreadList([0, null, null, 1])).toEqual([]);
    const message = Array.from({ length: 90 }, () => null as unknown);
    message[0] = `msg-f:${BigInt('0x18c0000000000002').toString(10)}`;
    message[6] = 1;
    message[10] = ['^i'];
    message[55] = '18c0000000000009';
    const thread = Array.from({ length: 25 }, () => null as unknown);
    thread[3] = 'thread-f:1';
    thread[4] = [message];
    expect(() => parseSyncThreadList([0, null, [[thread, 0]]])).toThrow(BrowserNeedsUpdateError);
  });
});

describe('Gmail browser client: 2 Google accounts of 1 profile (real web app, 2026-12-06)', () => {
  const SECOND = 'second-user@gmail.com';
  const DAY_MS = 86_400_000;
  let first: GmailWebFixture;
  let second: GmailWebFixture;

  /**
   * Account 0 answers lists in the `top` form, account 1 in the `sections` form with its own page size of 2, as the 2
   * accounts of the real profile did. `/mail/u/<n>/` and `/sync/u/<n>/` reach account n, and `authuser` sends a
   * visitor to its account's number. `dropCursor` removes the cursor from account 1's list answers. `thirdForm` moves
   * account 1's sections from `[19]` to `[20]`: a list answer of a form that the client does not know.
   */
  function twoAccounts(o: { dropCursor?: boolean; thirdForm?: boolean } = {}): void {
    const now = Date.now();
    const note = (id: string, minutes: number): GmailWebMessage => ({
      id,
      threadId: id,
      labelIds: ['INBOX'],
      internalDate: now - minutes * 60_000,
      snippet: `Note ${id}`,
      raw: rawMessage({
        from: 'Dee Work <dee@example.com>',
        to: SECOND,
        subject: `Note ${id}`,
        text: 'Note',
        date: new Date(now - minutes * 60_000),
        messageId: `<${id}@fixture.example>`,
      }),
    });
    first = createGmailWebFixture({ email: EMAIL });
    second = createGmailWebFixture({
      email: SECOND,
      messages: [
        ...secondGmailWebMailbox(SECOND, now),
        note('18e0000000000003', 200),
        note('18e0000000000004', 300),
        note('18e0000000000005', 400),
      ],
      listForm: 'sections',
      pageSize: 2,
    });
    dispatch = async (request) => {
      const url = new URL(request.path, 'http://fixture.invalid');
      if (request.method === 'GET' && url.pathname === '/mail/u/') {
        const n = url.searchParams.get('authuser') === SECOND ? 1 : 0;
        return { status: 302, headers: { location: `/mail/u/${n}/` }, body: '' };
      }
      const n = /^\/(?:mail|sync)\/u\/(\d+)\//.exec(url.pathname)?.[1];
      const reply = await (n === '1' ? second : first).route(request);
      if (
        !(o.dropCursor || o.thirdForm) ||
        n !== '1' ||
        !url.pathname.endsWith('/i/bv') ||
        typeof reply?.body !== 'string'
      )
        return reply;
      const answer = JSON.parse(reply.body) as unknown[];
      if (o.dropCursor) answer[13] = null;
      if (o.thirdForm) {
        answer[20] = answer[19];
        answer[19] = null;
      }
      return { ...reply, body: JSON.stringify(answer) };
    };
  }

  const clientOf = (p: Page, account: string) =>
    createGmailBrowserClient(p, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account,
    });

  async function walk(c: ReturnType<typeof clientOf>, q: string): Promise<{ ids: string[]; tokens: string[] }> {
    const ids: string[] = [];
    const tokens: string[] = [];
    let token: string | undefined;
    for (let i = 0; i < 20; i++) {
      const listed = await c.listSourceMessages(q, token);
      ids.push(...listed.ids);
      if (!listed.nextPageToken) break;
      tokens.push(listed.nextPageToken);
      token = listed.nextPageToken;
    }
    return { ids, tokens };
  }

  it('reads each account from its own mailbox in the list form that it answers, with disjoint id sets', async () => {
    twoAccounts();
    const other = (await browser.newPage()).page;
    try {
      const c0 = clientOf(page, EMAIL);
      const c1 = clientOf(other, SECOND);
      expect((await c0.getProfile()).emailAddress).toBe(EMAIL);
      expect((await c1.getProfile()).emailAddress).toBe(SECOND);
      const w0 = await walk(c0, '-in:spam -in:trash');
      const w1 = await walk(c1, '-in:spam -in:trash');
      expect(new Set(w0.ids)).toEqual(
        new Set(['18c0000000000001', '18c0000000000002', '18c0000000000003', '18c0000000000004']),
      );
      // Account 1 pages by the cursor of each answer (2, 2, then 1 thread), not by full pages.
      expect(w1.ids).toEqual([
        '18e0000000000001',
        '18e0000000000002',
        '18e0000000000003',
        '18e0000000000004',
        '18e0000000000005',
      ]);
      expect(w1.tokens).toHaveLength(2);
      for (const token of w1.tokens) expect(token).toMatch(/^\d+\.[A-Za-z0-9_-]+$/);
      expect(w0.ids.some((id) => w1.ids.includes(id))).toBe(false);
      // The history walk carries the cursor in its page token too.
      const since = String(Date.now() - 7 * DAY_MS);
      const history: string[] = [];
      let token: string | undefined;
      for (let i = 0; i < 10; i++) {
        const changes = await c1.sourceHistory(since, token);
        history.push(...changes.ids);
        if (!changes.nextPageToken) break;
        token = changes.nextPageToken;
      }
      expect(history).toEqual(w1.ids);
      // Each account's message reads come from its own mailbox.
      expect((await c1.getSourceMessage('18e0000000000004')).id).toBe('18e0000000000004');
      await expect(c1.getSourceMessage('18c0000000000002')).rejects.toBeInstanceOf(GmailSourceAbsentError);
      expect(first.calls().some((call) => call.includes('/u/1/'))).toBe(false);
      expect(second.calls().some((call) => call.includes('/u/0/'))).toBe(false);
      expect(first.stateChanges() + second.stateChanges()).toBe(0);
    } finally {
      await other.close().catch(() => undefined);
    }
  });

  it('refuses a next page without a cursor and a page token that it did not give', async () => {
    twoAccounts({ dropCursor: true });
    await expect(clientOf(page, SECOND).listSourceMessages('in:inbox')).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    await expect(clientOf(page, SECOND).listSourceMessages('in:inbox', '1.a/b')).rejects.toBeInstanceOf(
      BrowserNeedsUpdateError,
    );
  });

  it('reads the sections form of an empty list and refuses an unknown next-page flag', () => {
    const answer = (flag: unknown): unknown[] => {
      const value: unknown[] = Array.from({ length: 20 }, () => null);
      value[19] = [[2, null, flag, []]];
      return value;
    };
    expect(parseSyncListPage(answer(0))).toEqual({ form: 'sections', threads: [], more: false, cursor: null });
    expect(() => parseSyncListPage(answer(7))).toThrow(BrowserNeedsUpdateError);
    expect(parseSyncListPage([0, null, null, 0])).toEqual({ form: 'top', threads: [], more: false, cursor: null });
  });

  it('refuses a list answer of an unknown form instead of reading it as the end of the list', async () => {
    twoAccounts({ thirdForm: true });
    // Before the guard this answer read as an empty `top` page: 0 messages and no next page, so the walk was done.
    await expect(clientOf(page, SECOND).listSourceMessages('-in:spam -in:trash')).rejects.toBeInstanceOf(
      BrowserNeedsUpdateError,
    );
  });

  it('reads an empty `top` answer as the end only with no sync id in it and no cursor sent', () => {
    const empty = (): unknown[] => [0, null, null, 1];
    expect(parseSyncListPage(empty())).toEqual({ form: 'top', threads: [], more: false, cursor: null });
    expect(parseSyncListPage(empty(), { cursorSent: false }).threads).toEqual([]);
    // The `sections` form always answers with `[19]`: an answer without it to a request with a cursor is unknown.
    expect(() => parseSyncListPage(empty(), { cursorSent: true })).toThrow(BrowserNeedsUpdateError);
    // A thread or a message sync id anywhere in an answer with no list at `[2]` and `[19]`: the threads are elsewhere.
    const elsewhere = empty();
    elsewhere[25] = [[[null, null, null, 'thread-f:1', []]]];
    expect(() => parseSyncListPage(elsewhere)).toThrow(BrowserNeedsUpdateError);
    const message = empty();
    message[7] = { deep: [['msg-a:r-123']] };
    expect(() => parseSyncListPage(message)).toThrow(BrowserNeedsUpdateError);
    // A thread list at `[2]` after a cursor: the form changed in the walk.
    expect(() => parseSyncListPage([0, null, []], { cursorSent: true })).toThrow(BrowserNeedsUpdateError);
  });
});

it('reuses the verified download document between clients and reloads after navigation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-file-session-'));
  try {
    const read = (file: string) =>
      client().downloadSourceAttachment('18c0000000000002', 'bp-1', join(dir, file), new AbortController().signal);
    await read('a');
    await page.evaluate(() => Reflect.set(globalThis, 'testDownloadMarker', true));
    await read('b');
    expect(await page.evaluate(() => Reflect.get(globalThis, 'testDownloadMarker'))).toBe(true);
    await page.goto('about:blank');
    await read('c');
    expect(await page.evaluate(() => Reflect.has(globalThis, 'testDownloadMarker'))).toBe(false);
    await page.evaluate(() => {
      const globals = Reflect.get(globalThis, 'GLOBALS') as unknown[];
      globals[10] = 'other@example.org';
    });
    await expect(read('wrong-account')).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(fixture.stateChanges()).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
