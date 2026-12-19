import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer, type Pacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { validateOutlookMailPayload } from '../../../source/payloads/outlook-mail';
import { SourceItemError } from '../../../source/itemErrors';
import { mapOutlookMessage } from '../mapper';
import type { OwaConversationItem, OwaConversationRead } from '../source-client';
import {
  assertOutlookReadCall,
  createOutlookBrowserClient,
  isMailFolderClass,
  isOutlookReadCall,
  OUTLOOK_READ_ACTIONS,
  toEwsId,
  toRestId,
} from './client';
import {
  createOwaWebFixture,
  OWA_FIXTURE_ITEM_MIME,
  OWA_FIXTURE_PDF,
  type OwaFixtureAccount,
  type OwaWebFixture,
} from './__fixtures__/owaWeb';

const EMAIL = 'fixture-user@outlook.com';
const OTHER = 'fixture-work@contoso.example';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: OwaWebFixture;
let signedIn: OwaFixtureAccount[];
let page: Page;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-outlook-browser-'));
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
  signedIn = [{ email: EMAIL }, { email: OTHER, tenant: '11111111-1111-1111-1111-111111111111' }];
  fixture = createOwaWebFixture({ accounts: () => signedIn });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

function client(o: { account?: string; observeTimeoutMs?: number; pacer?: Pacer } = {}) {
  return createOutlookBrowserClient(page, {
    origins: server.origins('microsoft'),
    pacer: o.pacer ?? createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal: new AbortController().signal,
    account: o.account ?? EMAIL,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
  });
}

const options = { selfEmail: EMAIL, workDomains: [], ownAddresses: [], personalAddresses: [] };

/** The messages of the conversations that answered. */
const messagesOf = (reads: readonly OwaConversationRead[]): OwaConversationItem[] =>
  reads.flatMap((r) => ('items' in r ? r.items : []));

describe('Outlook browser client: folders, conversations, items and attachments (D5, D14)', () => {
  it('reads the signed-in address from the account page', async () => {
    const me = await client().me();
    expect(me).toEqual({ id: EMAIL, userPrincipalName: EMAIL, mail: EMAIL, proxyAddresses: [] });
    const work = await client({ account: OTHER }).me();
    expect(work.mail).toBe(OTHER);
  });

  it('lists the folders and the well-known ids with 1 FindFolder walk, in REST ids', async () => {
    const c = client();
    const [folders, known] = await Promise.all([c.folders(), c.wellKnownFolderIds()]);
    expect(known).toMatchObject({ inbox: 'fx-p-inbox', sentitems: 'fx-p-sentitems', archive: 'fx-p-archive' });
    expect(folders).toContainEqual({ id: 'fx-p-clients', parentFolderId: 'fx-p-inbox', displayName: 'Clients' });
    expect(fixture.actionsOf(EMAIL).filter((a) => a === 'FindFolder')).toHaveLength(2); // the page's own and 1
  });

  it('keeps only mail folders: the root also lists calendar, contacts, tasks and other folders', async () => {
    const folders = await client().folders();
    expect(folders.map((f) => f.displayName).sort()).toEqual(
      ['Archive', 'Clients', 'Deleted Items', 'Drafts', 'Inbox', 'Junk Email', 'Sent Items'].sort(),
    );
    expect(isMailFolderClass('IPF.Note')).toBe(true);
    expect(isMailFolderClass('IPF.Note.Microsoft.Conversation')).toBe(true);
    for (const other of ['IPF.Appointment', 'IPF.Contact', 'IPF.Task', 'IPF.Notes', 'IPF', null, undefined])
      expect(isMailFolderClass(other)).toBe(false);
  });

  it('lists the conversations of a folder from the newest and reads their items in every folder', async () => {
    const c = client();
    const page1 = await c.conversationPage('fx-p-inbox', null);
    expect(page1.conversations.map((x) => x.id)).toEqual(['conv-plan', 'conv-build', 'conv-kickoff']);
    expect(page1.conversations[0]!.lastDeliveryMs).toBeGreaterThan(page1.conversations[1]!.lastDeliveryMs);
    expect(page1.next).toBeNull();
    const reads = await c.conversationItems(['conv-plan', 'conv-gone']);
    expect(reads.map((r) => r.id)).toEqual(['conv-plan', 'conv-gone']);
    expect(messagesOf(reads).map((i) => [i.message.id, i.message.parentFolderId])).toEqual([
      ['fx-p-in-1', 'fx-p-inbox'],
      ['fx-p-sent-1', 'fx-p-sentitems'],
    ]);
    // A conversation that no longer exists has no messages, and no fault.
    expect(reads[1]).toEqual({ id: 'conv-gone', items: [], bad: [] });
  });

  // Value: protects=1 conversation that Outlook refuses does not fail the others of its batch, and is named as 1
  // conversation, not as a lost connection; fails_when=a refusal throws for the whole batch, or reads as
  // `outlook-mail-unavailable`; why_new=real app 2026-12-08, make-source-imports-resilient 8.2 (the connector's item
  // guard asks again alone and sets it aside); seam=none
  it('gives a conversation that Outlook refused as the fault of that 1 conversation, and the others of the batch', async () => {
    fixture.refuseConversation('conv-plan', 1);
    const reads = await client().conversationItems(['conv-plan', 'conv-build']);
    expect(reads[0]).toMatchObject({ id: 'conv-plan', error: { code: 'outlook-mail-conversation-unavailable' } });
    expect(reads[0] && 'error' in reads[0] && reads[0].error).toBeInstanceOf(SourceItemError);
    expect(messagesOf(reads).map((i) => i.message.id)).toEqual(['fx-p-in-2']);
    // Asked again alone, the conversation answers.
    expect(messagesOf(await client().conversationItems(['conv-plan'])).map((i) => i.message.id)).toContain('fx-p-in-1');
  });

  it('gives a message of another form as a bad message of its conversation, and reads the others', async () => {
    fixture.changeMessageForm('fx-p-sent-1');
    const [read] = await client().conversationItems(['conv-plan']);
    expect(read).toMatchObject({ id: 'conv-plan', bad: ['fx-p-sent-1'] });
    expect(messagesOf([read!]).map((i) => i.message.id)).toEqual(['fx-p-in-1']);
    // Read by its id, the message is the fault of that 1 message.
    await expect(client().message('fx-p-sent-1')).rejects.toMatchObject({
      code: 'outlook-mail-message-unreadable',
      itemKind: 'message',
      itemKey: 'fx-p-sent-1',
    });
  });

  it('gives a folder whose list Outlook refuses as the fault of that 1 folder', async () => {
    fixture.refuseFolder('fx-p-clients', 1);
    await expect(client().conversationPage('fx-p-clients', null)).rejects.toMatchObject({
      code: 'outlook-mail-folder-unavailable',
      itemKind: 'folder',
      itemKey: 'fx-p-clients',
    });
    expect((await client().conversationPage('fx-p-clients', null)).conversations.map((c) => c.id)).toEqual([
      'conv-proposal',
    ]);
  });

  it('asks for at most 100 items and reads the newest of a longer conversation alone', async () => {
    const start = Date.now() - 200 * 3_600_000;
    for (let n = 0; n < 130; n++)
      fixture.add(EMAIL, {
        id: `fx-long-${n}`,
        folder: 'inbox',
        subject: `Long ${n}`,
        conversationId: 'conv-long',
        receivedMs: start + n * 3_600_000,
      });
    const items = messagesOf(await client().conversationItems(['conv-long', 'conv-build']));
    const long = items.filter((i) => i.message.conversationId === 'conv-long').map((i) => i.message.id);
    expect(new Set(long).size).toBe(long.length);
    expect(long).toHaveLength(130);
    expect(long).toContain('fx-long-0');
    expect(long).toContain('fx-long-129');
    expect(items.some((i) => i.message.conversationId === 'conv-build')).toBe(true);
    expect(fixture.actionsOf(EMAIL).filter((a) => a === 'GetConversationItems')).toHaveLength(2);
  });

  it('maps messages that the existing Outlook payload validator accepts', async () => {
    const items = messagesOf(await client().conversationItems(['conv-plan']));
    const first = items.find((i) => i.message.id === 'fx-p-in-1')!;
    expect(first.message).toMatchObject({
      subject: 'Launch plan',
      isRead: false,
      flag: { flagStatus: 'flagged' },
      conversationId: 'conv-plan',
      hasAttachments: true,
    });
    const payload = mapOutlookMessage(
      first.message,
      { id: 'fx-p-inbox', role: 'inbox', name: 'Inbox', held: true },
      first.attachments,
      options,
    );
    expect(() => validateOutlookMailPayload(payload as never)).not.toThrow();
    expect(payload.attachments.map((a) => [a.attachmentId, a.kind])).toEqual([
      ['fx-att-deck', 'file'],
      ['fx-att-notes', 'item'],
      ['fx-att-plan', 'reference'],
    ]);
    expect(payload.attachments[2]!.link).toBe('https://onedrive.live.com/redir?resid=FIXTURE!101');
    expect(payload.participants.map((p) => `${p.role}:${p.value}`)).toEqual([
      'sender:ana@example.com',
      'to:fixture-user@outlook.com',
    ]);
    expect(payload.body).toContain('Here is the deck');
  });

  it('reads 1 message, its folder and its attachments; only ErrorItemNotFound reads as gone', async () => {
    const c = client();
    expect((await c.message('fx-p-arch-1'))?.subject).toBe('Contract signed');
    expect(await c.messageFolder('fx-p-cl-1')).toBe('fx-p-clients');
    expect((await c.attachments('fx-p-in-1')).map((a) => a.name)).toEqual([
      'deck.pdf',
      'Notes from last week',
      'Launch plan.docx',
    ]);
    fixture.destroy(EMAIL, 'fx-p-arch-1');
    expect(await c.message('fx-p-arch-1')).toBeNull();
    expect(await c.messageFolder('fx-p-arch-1')).toBeNull();
  });

  it('reads the folders of several messages in 1 GetItem call; only ErrorItemNotFound reads as gone', async () => {
    const c = client();
    fixture.destroy(EMAIL, 'fx-p-arch-1');
    const flags = await c.messageReadFlags!(['fx-p-cl-1', 'fx-p-arch-1', 'fx-p-in-1']);
    expect(flags.get('fx-p-cl-1')).toEqual({ parentFolderId: 'fx-p-clients', isRead: expect.any(Boolean) });
    expect(flags.has('fx-p-arch-1')).toBe(false);
    const folders = await c.messageFolders(['fx-p-cl-1', 'fx-p-arch-1', 'fx-p-in-1']);
    expect([...folders.entries()]).toEqual([
      ['fx-p-cl-1', 'fx-p-clients'],
      ['fx-p-arch-1', null],
      ['fx-p-in-1', expect.any(String)],
    ]);
    expect(await c.messageFolders([])).toEqual(new Map());
  });

  it('finds a moved message by its Internet Message-ID in the folders, with read calls only (review 14.1, 4)', async () => {
    const c = client();
    const internetMessageId = fixture.message(EMAIL, 'fx-p-in-1')!.internetMessageId!;
    fixture.move(EMAIL, 'fx-p-in-1', 'archive', 'fx-p-in-1-moved');
    const folders = (await c.folders()).map((f) => f.id);
    expect(await c.messageFolders(['fx-p-in-1'])).toEqual(new Map([['fx-p-in-1', null]]));
    expect(await c.findByInternetMessageId(internetMessageId, folders)).toEqual(['fx-p-in-1-moved']);
    expect(await c.findByInternetMessageId('<nowhere@example.com>', folders)).toEqual([]);
    expect(fixture.stateChanges()).toBe(0);
  });

  it('downloads the bytes of a file and of an item attachment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-owa-files-'));
    try {
      const c = client();
      expect(
        await c.downloadAttachment('fx-p-in-1', 'fx-att-deck', 'file', join(dir, 'a'), new AbortController().signal),
      ).toBe(OWA_FIXTURE_PDF.length);
      expect(readFileSync(join(dir, 'a')).equals(OWA_FIXTURE_PDF)).toBe(true);
      await c.downloadAttachment('fx-p-in-1', 'fx-att-notes', 'item', join(dir, 'b'), new AbortController().signal);
      expect(readFileSync(join(dir, 'b')).equals(OWA_FIXTURE_ITEM_MIME)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs only bounded attachment response facts for a changed shape', async () => {
    fixture.setMalformed('attachment');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(
        client().downloadAttachment(
          'private-message-id',
          'private-attachment-id',
          'file',
          join(tmpdir(), 'never'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-shape-changed' });
      const output = warn.mock.calls.flat().join(' ');
      expect(output).toContain('[outlook-mail-attachment]');
      expect(output).toContain('stage=shape');
      expect(output).not.toContain('private-message-id');
      expect(output).not.toContain('private-attachment-id');
      expect(output).not.toContain(EMAIL);
    } finally {
      warn.mockRestore();
    }
  });

  it.each(['message-body', 'event-body'] as const)(
    'exports a labeled inert preview for %s without MIME',
    async (failure) => {
      const dir = mkdtempSync(join(tmpdir(), 'brief-owa-preview-'));
      try {
        const path = join(dir, 'preview');
        fixture.setMalformed(failure);
        const r = await client().downloadAttachment(
          'fx-p-in-1',
          'fx-att-notes',
          'item',
          path,
          new AbortController().signal,
        );
        const text = readFileSync(path, 'utf8');
        expect(r).toEqual({ preview: true, bytes: Buffer.byteLength(text) });
        expect(text).toContain(failure === 'message-body' ? 'Outlook message preview' : 'Outlook calendar preview');
        expect(text).toContain('Saved notes');
        expect(text).not.toMatch(/tracker|hidden|<script/);
        expect(fixture.stateChanges()).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it('does not publish a clipped body or reinterpret a regular file as an item', async () => {
    for (const kind of ['file', 'item'] as const) {
      fixture.setMalformed(kind === 'file' ? 'message-body' : 'clipped-body');
      await expect(
        client().downloadAttachment(
          'fx-p-in-1',
          'fx-att-notes',
          kind,
          join(tmpdir(), 'never'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-missing-bytes' });
    }
  });

  it('classifies an HTTP refusal and missing expected bytes per attachment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-owa-error-'));
    try {
      fixture.setMalformed('attachment-http');
      await expect(
        client().downloadAttachment(
          'fx-p-in-1',
          'fx-att-deck',
          'file',
          join(dir, 'http'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-http-rejected' });
      fixture.setMalformed('attachment-missing-bytes');
      await expect(
        client().downloadAttachment(
          'fx-p-in-1',
          'fx-att-notes',
          'item',
          join(dir, 'missing'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-missing-bytes' });
      await expect(
        client().downloadAttachment(
          'fx-p-in-1',
          'fx-att-deck',
          'file',
          join(dir, 'missing'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-missing-bytes' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not publish a refused attachment or invalid base64 bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-owa-invalid-'));
    try {
      await expect(
        client().downloadAttachment(
          'fx-p-in-1',
          'missing-attachment',
          'file',
          join(dir, 'refused'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-item-refused' });
      fixture.setMalformed('attachment-invalid-bytes');
      await expect(
        client().downloadAttachment(
          'fx-p-in-1',
          'fx-att-deck',
          'file',
          join(dir, 'invalid'),
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: 'outlook-mail-attachment-missing-bytes' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves an unread message unread and calls only read actions', async () => {
    const c = client();
    await c.conversationPage('fx-p-inbox', null);
    await c.conversationItems(['conv-plan']);
    await c.message('fx-p-in-1');
    expect(fixture.message(EMAIL, 'fx-p-in-1')?.isRead).toBe(false);
    expect(fixture.stateChanges()).toBe(0);
    for (const action of fixture.actionsOf(EMAIL)) expect(OUTLOOK_READ_ACTIONS).toContain(action);
    for (const call of fixture.calls())
      expect(call === 'GET /mail/' || OUTLOOK_READ_ACTIONS.includes(call.replace(/^POST /, ''))).toBe(true);
  });

  it('refuses a call outside OUTLOOK_READ_CALLS', () => {
    expect(() => assertOutlookReadCall('POST', '/owa/service.svc?action=FindConversation&app=Mail')).not.toThrow();
    expect(() => assertOutlookReadCall('GET', '/mail/?login_hint=a%40b.c')).not.toThrow();
    for (const action of ['UpdateItem', 'SendItem', 'CreateItem', 'DeleteItem', 'MoveItem', 'MarkAllItemsAsRead'])
      expect(isOutlookReadCall('POST', `/owa/service.svc?action=${action}&app=Mail`)).toBe(false);
    expect(isOutlookReadCall('POST', '/owa/service.svc?action=GetItem&app=Mail&extra=1')).toBe(false);
    expect(isOutlookReadCall('GET', '/mail/deeplink/compose')).toBe(false);
  });

  it('keeps the REST ids of held records: the Exchange form differs only in 2 characters', () => {
    expect(toEwsId('AAMk-AD_x')).toBe('AAMk/AD+x');
    expect(toRestId(toEwsId('AAMkADg-_=='))).toBe('AAMkADg-_==');
  });

  it('throws BrowserSignInNeededError on a signed-out page and on a refused data call', async () => {
    signedIn = [];
    await expect(client().me()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    signedIn = [{ email: EMAIL }];
    const c = client();
    await c.me();
    signedIn = [];
    await expect(c.conversationPage('fx-p-inbox', null)).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('throws BrowserSignInNeededError when the page opens another account', async () => {
    signedIn = [{ email: OTHER }];
    await expect(client().me()).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('distinguishes a missing startup request from a malformed answer', async () => {
    fixture.setMalformed('page');
    await expect(client({ observeTimeoutMs: 1_500 }).me()).rejects.toMatchObject({ code: 'source-check-failed' });
    fixture.setMalformed('folders');
    await expect(client().folders()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    fixture.setMalformed('conversations');
    await expect(client().conversationPage('fx-p-inbox', null)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    fixture.setMalformed('items');
    await expect(client().conversationItems(['conv-plan'])).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    fixture.setMalformed('item');
    await expect(client().message('fx-p-in-1')).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    fixture.setMalformed('attachment');
    await expect(
      client().downloadAttachment(
        'fx-p-in-1',
        'fx-att-deck',
        'file',
        join(tmpdir(), 'never'),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'outlook-mail-attachment-shape-changed' });
  });

  it('waits at least the retry time that Microsoft gives, then continues', async () => {
    const waits: Array<number | undefined> = [];
    const base = createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock });
    const pacer: Pacer = {
      beforeRequest: (signal) => base.beforeRequest(signal),
      throttled: (ms) => {
        waits.push(ms);
        base.throttled(ms);
      },
      succeeded: () => base.succeeded(),
    };
    const c = client({ pacer });
    await c.me();
    fixture.throttleOnce(1);
    const page1 = await c.conversationPage('fx-p-inbox', null);
    expect(page1.conversations.length).toBeGreaterThan(0);
    expect(waits).toEqual([1_000]);
  });

  it('keeps the page bearer token out of every error message', async () => {
    const c = client();
    await c.me();
    fixture.setMalformed('items');
    const error = await c.conversationItems(['conv-plan']).catch((e: unknown) => e as Error);
    expect(String((error as Error).message)).not.toMatch(/owa-bearer-/);
    expect(JSON.stringify(error)).not.toMatch(/owa-bearer-/);
  });
});

it('reuses the verified download document between clients and reloads after navigation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-file-session-'));
  try {
    const read = (file: string) =>
      client().downloadAttachment('fx-p-in-1', 'fx-att-deck', 'file', join(dir, file), new AbortController().signal);
    await read('a');
    await page.evaluate(() => Reflect.set(globalThis, 'testDownloadMarker', true));
    await read('b');
    expect(await page.evaluate(() => Reflect.get(globalThis, 'testDownloadMarker'))).toBe(true);
    await page.goto('about:blank');
    await read('c');
    expect(await page.evaluate(() => Reflect.has(globalThis, 'testDownloadMarker'))).toBe(false);
    signedIn = [{ email: OTHER }];
    await page.evaluate(() => {
      const storage = (globalThis as unknown as { localStorage: { removeItem(key: string): void } }).localStorage;
      storage.removeItem('msal.3.account.keys');
    });
    await expect(read('wrong-account')).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(fixture.stateChanges()).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
