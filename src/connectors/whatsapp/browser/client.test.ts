/**
 * The WhatsApp browser client on fixture pages of WhatsApp Web (add-browser-session-sources task 9.3): the rendered
 * chat list and messages, the operation allowlist, and the lost-session and changed-page states.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import {
  createWhatsappBrowserClient,
  createWhatsappPage,
  WHATSAPP_READ_OPERATIONS,
  WHATSAPP_WRITE_OPERATIONS,
  whatsappOperationGate,
  WhatsappOperationRefusedError,
  type WhatsappPageOptions,
} from './client';
import {
  createWhatsappWebFixture,
  defaultWhatsappChats,
  numberedWhatsappChats,
  type WhatsappWebFixture,
} from './__fixtures__/whatsappWeb';

const NOW = Date.now();
const ANA = '15550002222@s.whatsapp.net';
const FAMILY = '120363001@g.us';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: WhatsappWebFixture;
let paired: string | null;
let corrupt: boolean;
/** Rows whose React property `msg` has no time: only the text label of `data-pre-plain-text` names it. */
let noKeyTime: boolean;
/** A change of the chat list markup in every page answer: the real page changed its form. */
let listChange: [RegExp, string] | null;
let page: Page;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => {
      const reply = await fixture.route(request);
      if (reply && listChange && typeof reply.body === 'string')
        return { ...reply, body: reply.body.replace(listChange[0], listChange[1]) };
      if (reply && corrupt && request.path.startsWith('/__fixture/wa/open'))
        return {
          ...reply,
          // A row whose React property `msg` has no key: its `data-id` alone is the bare id.
          body: String(reply.body).replace(/data-fixture-msg="[^"]*"/g, 'data-fixture-msg="{}"'),
        };
      if (reply && noKeyTime && request.path.startsWith('/__fixture/wa/open'))
        return { ...reply, body: String(reply.body).replace(/&#34;t&#34;:\d+,/g, '') };
      if (reply || request.provider !== 'whatsapp') return reply;
      // Not paired: WhatsApp Web shows its pairing code.
      return {
        type: 'text/html',
        body: '<!doctype html><canvas aria-label="Scan this QR code to link a device!"></canvas>',
      };
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-client-'));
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
  paired = '15550001234';
  corrupt = false;
  noKeyTime = false;
  listChange = null;
  fixture = createWhatsappWebFixture({ number: () => paired, now: NOW });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

const options = (): WhatsappPageOptions => ({
  origins: server.origins('whatsapp'),
  pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
  signal: new AbortController().signal,
  ownJid: '15550001234@s.whatsapp.net',
  loadTimeoutMs: 5_000,
});

describe.skipIf(process.platform === 'win32')('the WhatsApp browser client on fixture pages (task 9.3)', () => {
  it('reads direct and group chats from the rendered page, and no Channel, status, call or poll', async () => {
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const view = client.view();
    expect(
      view.pageChats!()
        .filter((c) => c.readAt !== undefined)
        .map((c) => c.jid)
        .sort(),
    ).toEqual([ANA, FAMILY, '15550005555@s.whatsapp.net'].sort());
    // Channels and the status list are never opened.
    expect([...fixture.opened().keys()].sort()).toEqual(['120363001@g.us', '15550002222@c.us', '15550005555@c.us']);
    const ana = view.chatMessages!(ANA);
    expect(ana.map((r) => r.msg_id)).toEqual(['ANA1', 'ANA2', 'ANA4']);
    expect(ana[0]).toMatchObject({ chat_kind: 'dm', from_me: 0, sender_jid: ANA, text: 'Dinner at 8?' });
    expect(ana[1]).toMatchObject({ from_me: 1, sender_jid: null });
    expect(ana[2]).toMatchObject({ quoted_msg_id: 'ANA2' });
    expect(view.reactions(ANA)).toEqual([
      expect.objectContaining({ reaction_to_id: 'ANA2', emoji: '👍', sender_jid: ANA, from_me: 0 }),
    ]);
    const family = view.chatMessages!(FAMILY);
    expect(family.map((r) => r.msg_id)).toEqual(['FAM1', 'FAM2']);
    expect(family[1]).toMatchObject({
      chat_kind: 'group',
      sender_jid: '15550003333@s.whatsapp.net',
      media_type: 'image',
      media_caption: 'The lake',
      mime_type: 'image/png',
    });
    expect(view.contactName('15550003333@s.whatsapp.net')?.push_name).toBe('Bo');
    expect(view.groupNames('', 10)).toEqual([{ jid: FAMILY, name: 'Family' }]);
    // The minute the page shows is the message time.
    expect(ana[0]!.ts * 1000).toBe(fixture.chat('15550002222@c.us').messages[0]!.at);
  }, 60_000);

  // Value: protects=the phone number of a WhatsApp Web sender that the page names by a linked id; fails_when=the
  // reader does not read the page's contact table, takes a row of another form, or makes the table in a page that
  // has none; why_new=owner report of 2026-12-08 ("Hidden number" for every direct chat); seam=none
  it('reads the phone number of each linked id from the page’s contact table, and makes no table', async () => {
    // In-page scripts as text: the Node types of this project have no IndexedDB.
    const tables = (): Promise<string[]> =>
      page.evaluate<string[]>(`indexedDB.databases().then((all) => all.map((each) => each.name))`);
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    // The fixture page has no contact table: nothing is known, and the read made no database.
    expect(client.view().phoneOf?.('777000111222333@lid')).toBeNull();
    expect(await tables()).not.toContain('model-storage');
    await page.evaluate(`new Promise((resolve, reject) => {
      const request = indexedDB.open('model-storage');
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('contact', { keyPath: 'id' });
        store.put({ id: '777000111222333@lid', phoneNumber: '15550009999@c.us', name: 'Cy' });
        store.put({ id: '888000111222333@lid', pushname: 'No number' });
        store.put({ id: '999000111222333@lid', phoneNumber: 'not-a-number' });
        store.put({ id: '15550007777@s.whatsapp.net', phoneNumber: '15550007777@c.us' });
      };
      request.onsuccess = () => {
        request.result.close();
        resolve(null);
      };
      request.onerror = () => reject(request.error);
    })`);
    await client.sync();
    const view = client.view();
    expect(view.phoneOf?.('777000111222333@lid')).toBe('15550009999@s.whatsapp.net');
    expect(view.phoneOf?.('777000111222333:4@lid')).toBe('15550009999@s.whatsapp.net');
    expect(view.phoneOf?.('888000111222333@lid')).toBeNull();
    expect(view.phoneOf?.('999000111222333@lid')).toBeNull();
    expect(view.phoneOf?.('15550007777@s.whatsapp.net')).toBeNull();
  }, 60_000);

  // Value: protects=mutes and stars on the browser path (owner decision 2026-12-07) without a read receipt;
  // fails_when=a mute needs the chat opened, an expired mute reads as muted, or a star is read from an unread chat.
  it('reads each mute from the chat list without opening the chat, and the stars of the messages it reads', async () => {
    fixture.chat('15550002222@c.us').muteExpiration = Math.floor((NOW + 3_600_000) / 1000);
    fixture.chat('120363001@g.us').muteExpiration = Math.floor((NOW - 3_600_000) / 1000);
    fixture.chat('15550005555@c.us').muteExpiration = -1;
    fixture.chat('15550005555@c.us').messages[0]!.starred = true;
    fixture.chat('15550002222@c.us').messages.find((m) => m.id === 'ANA2')!.starred = true;
    fixture.markUnread('15550005555@c.us', 1);
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const view = client.view();
    expect(view.chatPreferences('', 10)).toEqual([
      { jid: FAMILY, state: 'unmuted', until: null },
      { jid: ANA, state: 'until', until: Math.floor((NOW + 3_600_000) / 1000) * 1000 },
      { jid: '15550005555@s.whatsapp.net', state: 'permanent', until: null },
    ]);
    expect(view.chatPreferences(ANA, 1)).toEqual([
      { jid: '15550005555@s.whatsapp.net', state: 'permanent', until: null },
    ]);
    // Dee's chat shows an unread count: it is not opened. Its star comes from the chat model's loaded messages only,
    // for a message that Brief holds.
    expect(fixture.opened().has('15550005555@c.us')).toBe(false);
    expect(view.starObservations!().filter((o) => o.heldOnly && o.starred)).toEqual([
      { chatJid: '15550005555@s.whatsapp.net', msgId: 'DEE1', starred: true, heldOnly: true },
    ]);
    const read = view.starObservations!().filter((o) => !o.heldOnly);
    expect(read.sort((a, b) => a.msgId.localeCompare(b.msgId))).toEqual([
      { chatJid: ANA, msgId: 'ANA1', starred: false },
      { chatJid: ANA, msgId: 'ANA2', starred: true },
      { chatJid: ANA, msgId: 'ANA4', starred: false },
      { chatJid: FAMILY, msgId: 'FAM1', starred: false },
      { chatJid: FAMILY, msgId: 'FAM2', starred: false },
    ]);
  }, 60_000);

  it('opens only the chats whose chat list entry changed since the committed marks', async () => {
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const marks = new Map(client.view().pageChats!().map((c) => [c.jid, c.mark]));
    fixture.add('15550005555@c.us', { id: 'DEE2', at: NOW, text: 'Still on?', senderName: 'Dee' });
    // The page updates its chat list itself; wait for the change to show.
    await page.waitForFunction("document.querySelector('#pane-side')?.textContent?.includes('Still on?')");
    const before = new Map(fixture.opened());
    await client.sync({ marks });
    const opened = [...fixture.opened()].filter(([jid, n]) => n !== before.get(jid)).map(([jid]) => jid);
    expect(opened).toEqual(['15550005555@c.us']);
    // A reconciliation reads a named chat again although it did not change.
    await client.sync({ marks: new Map(client.view().pageChats!().map((c) => [c.jid, c.mark])), revisit: [ANA] });
    expect(fixture.opened().get('15550002222@c.us')).toBe(2);
  }, 60_000);

  it('rechecks a pending outgoing message after its ack changes without a new chat-list mark', async () => {
    let clock = NOW;
    fixture.add('15550002222@c.us', { id: 'ANAACK', at: NOW, text: 'On my way', fromMe: true, pending: true });
    const client = createWhatsappBrowserClient(page, { ...options(), now: () => clock });
    await client.sync();
    const marks = new Map(client.view().pageChats!().map((c) => [c.jid, c.mark]));
    expect(client.view().chatMessages!(ANA).map((row) => row.msg_id)).not.toContain('ANAACK');
    expect(client.view().restored!(ANA, [JSON.stringify([ANA, 'ANAACK'])])).toEqual([]);
    const before = fixture.opened().get('15550002222@c.us') ?? 0;
    const listVersion = await page.evaluate<string>(
      "document.querySelector('#pane-side')?.getAttribute('data-version') ?? ''",
    );

    fixture.acknowledge();
    await page.waitForFunction(
      `document.querySelector('#pane-side')?.getAttribute('data-version') !== ${JSON.stringify(listVersion)}`,
    );
    expect(new Map(client.view().pageChats!().map((c) => [c.jid, c.mark]))).toEqual(marks);
    await client.sync({ marks });
    expect(fixture.opened().get('15550002222@c.us')).toBe(before);

    const readVersion = await page.evaluate<string>(
      "document.querySelector('#pane-side')?.getAttribute('data-version') ?? ''",
    );
    fixture.markUnread('15550002222@c.us', 1);
    await page.waitForFunction(
      `document.querySelector('#pane-side')?.getAttribute('data-version') !== ${JSON.stringify(readVersion)}`,
    );
    clock += 30 * 60_000 + 1;
    await client.sync({ marks });
    expect(fixture.opened().get('15550002222@c.us')).toBe(before);

    const unreadVersion = await page.evaluate<string>(
      "document.querySelector('#pane-side')?.getAttribute('data-version') ?? ''",
    );
    fixture.markUnread('15550002222@c.us', 0);
    await page.waitForFunction(
      `document.querySelector('#pane-side')?.getAttribute('data-version') !== ${JSON.stringify(unreadVersion)}`,
    );
    await client.sync({ marks });
    expect(fixture.opened().get('15550002222@c.us')).toBe(before + 1);
    expect(client.view().chatMessages!(ANA).map((row) => row.msg_id)).toContain('ANAACK');
    await client.sync({ marks });
    expect(fixture.opened().get('15550002222@c.us')).toBe(before + 1);
  }, 60_000);

  // Value: protects=the first walk opens the chats with activity inside the history window, newest first, and stops
  // opening chats once 4 chats in a row (more than the 3 pinned chats that can head the list) had no message inside
  // the window: the chat list is ordered by last activity; fails_when=every chat of the list is opened 1 by one, also
  // chats whose last message is years old (about 70 minutes on the real account for 241 such chats); why_new=real app
  // re-run 2026-12-07, owner scope (cover the last 6 months first); seam=none
  it('opens no chat below 4 chats in a row whose newest message is older than the window', async () => {
    const DAY = 86_400_000;
    for (let i = 0; i < 6; i++)
      fixture.chats.push({
        jid: `1555000090${i}@c.us`,
        name: `Old ${i}`,
        messages: [{ id: `OLD${i}`, at: NOW - (200 + i) * DAY, text: 'Long ago' }],
      });
    const client = createWhatsappBrowserClient(page, options());
    const first = await client.sync({ since: NOW - 30 * DAY });
    const openedOld = [...fixture.opened().keys()].filter((jid) => jid.startsWith('1555000090'));
    expect(openedOld.sort()).toEqual(['15550000900@c.us', '15550000901@c.us', '15550000902@c.us', '15550000903@c.us']);
    expect(first).toMatchObject({ more: 0 });
    // The chats beyond them stay unopened at the next check too.
    const before = new Map(fixture.opened());
    const marks = new Map(
      client.view().pageChats!()
        .filter((c) => c.readAt !== undefined)
        .map((c) => [c.jid, c.mark]),
    );
    await client.sync({ since: NOW - 30 * DAY, marks });
    expect(fixture.opened()).toEqual(before);
  }, 60_000);

  // Value: protects=a check that gave the page to another source (fair turns inside an account) resumes without opening
  // again the chats that it read; fails_when=each turn opens every due chat again, so a long check never ends;
  // why_new=add-browser-session-sources fair page lease (first real app import 2026-12-06); seam=none
  it('a check that runs again before its marks are committed does not open again the chats that it read', async () => {
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const before = new Map(fixture.opened());
    // No mark was committed: the import of the first turn did not run yet.
    await client.sync();
    expect(fixture.opened()).toEqual(before);
    // A chat that changed since its read is opened again.
    fixture.add('15550005555@c.us', { id: 'DEE3', at: NOW, text: 'Here now', senderName: 'Dee' });
    await page.waitForFunction("document.querySelector('#pane-side')?.textContent?.includes('Here now')");
    await client.sync();
    expect(fixture.opened().get('15550005555@c.us')).toBe((before.get('15550005555@c.us') ?? 0) + 1);
  }, 60_000);

  it('a validated deletion marker is the only deletion evidence, and a missing message is no evidence', async () => {
    fixture.chat('15550002222@c.us').messages[0]!.deleted = true;
    fixture.chat('15550002222@c.us').messages.splice(1, 1);
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const view = client.view();
    expect(view.tombstones()).toEqual([
      expect.objectContaining({ chat_jid: ANA, msg_id: 'ANA1', deletion_reason: 'whatsapp-revoke' }),
    ]);
    expect(view.chatMessages!(ANA).map((r) => r.msg_id)).toEqual(['ANA4']);
  }, 60_000);

  it('a page that shows the pairing code, or another number, is Sign-in needed', async () => {
    paired = null;
    await expect(createWhatsappBrowserClient(page, options()).sync()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    paired = '15559999999';
    await expect(createWhatsappBrowserClient(page, options()).sync()).rejects.toBeInstanceOf(BrowserSignInNeededError);
  }, 60_000);

  it('message rows without the expected form in every chat are Brief needs an update, and the view holds nothing of them', async () => {
    corrupt = true;
    const client = createWhatsappBrowserClient(page, options());
    await expect(client.sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(client.view().chatSpans()).toEqual([]);
    expect(client.view().pageChats!().filter((c) => c.readAt !== undefined)).toEqual([]);
  }, 60_000);

  // Value: protects=message times: the text label's date order follows the language (day and month swap in a day-month
  // locale), so a row whose key has no time is never given a date: 1 such row is set aside (make-source-imports-
  // resilient 10.2), and such rows in every chat are a changed page; fails_when=the client stores the time read from
  // the label in US order; why_new=second review pass 2026-12-07 (a fixture-only form that can give wrong data);
  // seam=fixture pages
  it('message rows whose key has no time are Brief needs an update, not a date read from their label', async () => {
    noKeyTime = true;
    const client = createWhatsappBrowserClient(page, options());
    await expect(client.sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(client.view().chatSpans()).toEqual([]);
  }, 60_000);

  it('sets aside 1 message row whose key has no time, and holds the other rows of its chat', async () => {
    fixture.breakMessage('15550002222@c.us', 'ANA1', 'no-time');
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const view = client.view();
    expect(view.chatMessages(ANA).map((r) => r.msg_id)).toEqual(['ANA2', 'ANA4']);
    expect(view.setAside!(ANA)).toEqual([
      { kind: 'message', key: JSON.stringify([ANA, 'ANA1']), containerKey: ANA, code: 'whatsapp-message-unreadable' },
    ]);
  }, 60_000);

  it('a chat list of a changed form is Brief needs an update; only a loaded empty list is empty (review 14.1, 9)', async () => {
    // The rows show, but their cells have another form.
    listChange = [/data-testid="(cell-frame-container|message-yourself-row)"/g, 'data-testid="cell-frame-v2"'];
    await expect(createWhatsappBrowserClient(page, options()).sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // The rows have another form: the list shows no row that Brief knows.
    listChange = [/role="row"/g, 'role="listitem"'];
    await page.reload();
    await expect(createWhatsappBrowserClient(page, options()).sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // A loaded list that says it has no row is a successful empty check.
    listChange = null;
    fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats: [] });
    await page.reload();
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    expect(client.view().pageChats!()).toEqual([]);
  }, 60_000);

  it('downloads media bytes through the page, and asks the phone again only for expired media', async () => {
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const out = mkdtempSync(join(tmpdir(), 'brief-whatsapp-media-'));
    try {
      await client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'photo'));
      expect(readFileSync(join(out, 'photo'), 'utf8')).toBe('fixture-png-bytes');
      expect(fixture.rerequests()).toEqual([]);
      fixture.chat('120363001@g.us').messages[1]!.media!.expired = true;
      // The page renders the chat again, and WhatsApp shows the media as expired.
      fixture.add('120363001@g.us', { id: 'FAM4', at: NOW, sender: '15550003333', senderName: 'Bo', text: 'More' });
      await page.waitForFunction('!!document.querySelector(\'#main [data-testid="media-state-download"]\')');
      await expect(client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'again'))).rejects.toMatchObject({
        code: 'whatsapp-media-expired',
      });
      await client.media.mediaRerequest(FAMILY, 'FAM2', join(out, 'again'));
      expect(fixture.rerequests()).toEqual(['FAM2']);
      expect(readFileSync(join(out, 'again'), 'utf8')).toBe('fixture-png-bytes');
      const limited = createWhatsappBrowserClient(page, { ...options(), maxMediaBytes: 4 });
      await expect(limited.media.mediaDownload(FAMILY, 'FAM2', join(out, 'big'))).rejects.toMatchObject({
        code: 'whatsapp-media-over-limit',
      });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  // Value: protects=a file whose bytes the page cannot read fails only that file, so the file pass goes on; a page that
  // does not answer stays whatsapp-unreachable, which stops the pass; fails_when=1 unreadable file stops every other
  // download; why_new=make-source-imports-resilient 16.2; seam=the page's fetch of a blob address
  it('gives a file whose bytes the page cannot read its own code, and a page that does not answer the outage code', async () => {
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const out = mkdtempSync(join(tmpdir(), 'brief-whatsapp-media-'));
    try {
      // The page's read of a blob address fails inside the page.
      await page.evaluate(`(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, init) =>
          String(url).startsWith('blob:') ? Promise.reject(new TypeError('Failed to fetch')) : original(url, init);
      })()`);
      await expect(client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'photo'))).rejects.toMatchObject({
        code: 'whatsapp-media-read-failed',
      });
      await page.close();
      await expect(client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'again'))).rejects.toMatchObject({
        code: 'whatsapp-unreachable',
      });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  it('loads older history of one chat on request, up to the start of its history', async () => {
    const at = (n: number) => Math.floor((NOW - (10 - n) * 3_600_000) / 60_000) * 60_000;
    fixture = createWhatsappWebFixture({
      number: () => paired,
      now: NOW,
      pageSize: 2,
      chats: [
        {
          jid: '15550002222@c.us',
          name: 'Ana',
          messages: [1, 2, 3, 4, 5].map((n) => ({ id: `OLD${n}`, at: at(n), text: `m${n}`, senderName: 'Ana' })),
        },
      ],
    });
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    expect(client.view().chatMessages!(ANA).map((r) => r.msg_id)).toEqual(['OLD4', 'OLD5']);
    const one = await client.olderHistory(ANA, 1);
    expect(one).toMatchObject({ requestsSent: 1, messagesAdded: 2 });
    expect(one.stop).toBeUndefined();
    expect(client.view().chatMessages!(ANA).map((r) => r.msg_id)).toEqual(['OLD2', 'OLD3', 'OLD4', 'OLD5']);
    const rest = await client.olderHistory(ANA, 5);
    expect(rest).toMatchObject({ messagesAdded: 1, stop: 'start-of-history' });
    expect(client.view().chatMessages!(ANA)).toHaveLength(5);
  }, 60_000);

  it('an acquisition context reaches no write operation: the gate refuses before any page action', async () => {
    expect(WHATSAPP_READ_OPERATIONS).toEqual([
      'pairing-state',
      'chat-list',
      'open-chat',
      'older-messages',
      'media-download',
      'media-rerequest',
    ]);
    // Brief does not create WhatsApp groups on this path (owner decision 2026-12-06).
    expect(WHATSAPP_WRITE_OPERATIONS).toEqual([
      'verify-recipient',
      'send-text',
      'send-file',
      'react',
      'operation-status',
    ]);
    for (const write of WHATSAPP_WRITE_OPERATIONS)
      expect(() => whatsappOperationGate('acquisition')(write)).toThrow(WhatsappOperationRefusedError);
    for (const read of ['chat-list', 'open-chat', 'older-messages'])
      expect(() => whatsappOperationGate('composer')(read)).toThrow(WhatsappOperationRefusedError);
    const served = server.requests().length;
    const wa = createWhatsappPage(page, options(), 'acquisition');
    let ran = false;
    expect(() =>
      wa.run('send-text', async () => {
        ran = true;
      }),
    ).toThrow(WhatsappOperationRefusedError);
    expect(ran).toBe(false);
    expect(server.requests().length).toBe(served);
  });
});

describe('the WhatsApp browser client on the real page form (2026-12-06)', () => {
  it('lists chats by their React chat id with unread and own-chat flags, and opens only the chats it accepts', async () => {
    const chats = defaultWhatsappChats(NOW);
    chats.find((c) => c.name === 'Dee')!.unread = 2;
    const sent = Math.floor((NOW - 30 * 60_000) / 60_000) * 60_000;
    chats.push({
      jid: '201234567890123@lid',
      name: 'Me',
      self: true,
      messages: [
        { id: 'SELF1', at: sent, text: 'Note to self', fromMe: true },
        {
          id: 'SELF2',
          at: sent + 60_000,
          fromMe: true,
          kind: 'document',
          media: { mime: 'application/pdf', filename: 'plan.pdf', bytes: Buffer.from('fixture-pdf') },
        },
      ],
    });
    fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats });
    const client = createWhatsappBrowserClient(page, options());
    await client.sync({ open: (chat) => chat.self === true && chat.unread !== true });
    const view = client.view();
    const listed = view.pageChats!();
    expect(listed.map((c) => [c.name, c.kind, c.unread ?? false, c.self ?? false])).toEqual(
      expect.arrayContaining([
        ['Me', 'dm', false, true],
        ['Dee', 'dm', true, false],
        ['Family', 'group', false, false],
      ]),
    );
    // Only the own chat opened: no chat with an unread count, no other chat.
    expect([...fixture.opened().keys()]).toEqual(['201234567890123@lid']);
    const messages = view.chatMessages!('201234567890123@lid');
    expect(messages.map((m) => [m.msg_id, m.from_me, m.ts, m.media_type])).toEqual([
      ['SELF1', 1, Math.floor(sent / 1000), null],
      ['SELF2', 1, Math.floor((sent + 60_000) / 1000), 'document'],
    ]);
    expect(messages[1]).toMatchObject({ filename: 'plan.pdf', mime_type: 'application/pdf', file_length: 11 });
  }, 60_000);

  // Value: protects=a chat that gains an unread count after the chat list read is still never opened, also when its
  // row is clicked moments later; fails_when=the click marks new messages read; why_new=first real app import
  // 2026-12-06 (a check opens up to 50 chats over minutes); seam=none
  it('does not open a chat whose row shows an unread count at the moment of the click', async () => {
    const client = createWhatsappBrowserClient(page, options());
    const wa = client.pageOps;
    await wa.ensureApp();
    const dee = (await wa.readChatList()).find((c) => c.name === 'Dee')!;
    expect(dee.unread).toBeUndefined();
    fixture.markUnread('15550005555@c.us', 1);
    await page.waitForFunction('!!document.querySelector(\'#pane-side [data-testid="icon-unread-count"]\')');
    await expect(wa.openChat(dee.jid, dee.name)).rejects.toMatchObject({ code: 'whatsapp-chat-unread' });
    expect(fixture.opened().has('15550005555@c.us')).toBe(false);
  }, 60_000);

  // Value: protects=one chat that the page does not open stops neither the check nor the account: the check reads the
  // other chats and sets that chat aside; media and older history of such a chat fail only that request;
  // fails_when=one refused click moves the account to needs-update; why_new=first real app import 2026-12-06
  // (needs-update whatsapp.chat-row after the own chat), make-source-imports-resilient 10.3; seam=none
  it('sets aside a chat that does not open, reads the others, and media of it fails only that request', async () => {
    fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, deadRows: ['15550002222@c.us'] });
    const client = createWhatsappBrowserClient(page, { ...options(), loadTimeoutMs: 1_500 });
    await client.sync();
    const view = client.view();
    expect(view.setAside!(ANA)).toEqual([{ kind: 'chat', key: ANA, code: 'whatsapp-chat-unreadable' }]);
    expect(view.chatMessages(ANA)).toEqual([]);
    expect(view.chatMessages(FAMILY).map((r) => r.msg_id)).toEqual(['FAM1', 'FAM2']);
    expect(view.chatMessages('15550005555@s.whatsapp.net').map((r) => r.msg_id)).toEqual(['DEE1']);
    await expect(client.media.mediaDownload(ANA, 'ANA1', join(tmpdir(), 'brief-never-written'))).rejects.toMatchObject({
      code: 'whatsapp-history-unavailable',
    });
    await expect(client.olderHistory(ANA, 1)).rejects.toMatchObject({ code: 'whatsapp-history-unavailable' });
  }, 90_000);

  // Value: protects=the changed-page rule of a chat view (make-source-imports-resilient D7): a few chats that do not open
  // are set aside, many stop the account and set nothing aside, a chat with an unread count is a deliberate skip, and a
  // chat list of another form stops the account; fails_when=2 dead chats stop the account, 6 dead chats are set aside,
  // an unread chat is set aside or counted, or a changed list is read; why_new=make-source-imports-resilient 10.3;
  // seam=none
  describe('chats that do not open (make-source-imports-resilient 10.3)', () => {
    const PERSON = (n: number): string => `${15550010000 + n}@c.us`;
    const RECORD = (n: number): string => `${15550010000 + n}@s.whatsapp.net`;
    const quick = (): WhatsappPageOptions => ({ ...options(), loadTimeoutMs: 1_500 });

    it('ends the check with no failure and sets aside 2 dead chats of 10', async () => {
      fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats: numberedWhatsappChats(NOW, 10) });
      fixture.refuseOpen(PERSON(3));
      fixture.refuseOpen(PERSON(7));
      const client = createWhatsappBrowserClient(page, quick());
      await expect(client.sync()).resolves.toMatchObject({ opened: 8, more: 0 });
      const view = client.view();
      for (let n = 1; n <= 10; n++) {
        const dead = n === 3 || n === 7;
        expect(view.setAside!(RECORD(n))).toEqual(
          dead ? [{ kind: 'chat', key: RECORD(n), code: 'whatsapp-chat-unreadable' }] : [],
        );
        expect(view.chatMessages(RECORD(n)).map((r) => r.msg_id)).toEqual(dead ? [] : [`NUM${n}`]);
      }
    }, 90_000);

    it('stops the account for 6 dead chats of 10, and sets nothing aside and holds nothing', async () => {
      fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats: numberedWhatsappChats(NOW, 10) });
      for (const n of [2, 4, 6, 8, 9, 10]) fixture.refuseOpen(PERSON(n));
      const client = createWhatsappBrowserClient(page, quick());
      await expect(client.sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      const view = client.view();
      for (let n = 1; n <= 10; n++) {
        expect(view.setAside!(RECORD(n))).toEqual([]);
        expect(view.chatMessages(RECORD(n))).toEqual([]);
      }
      expect(view.pageChats!().filter((c) => c.readAt !== undefined)).toEqual([]);
    }, 120_000);

    it('skips a chat with an unread count, and never sets it aside or counts it as failed', async () => {
      const chats = numberedWhatsappChats(NOW, 10);
      for (const n of [1, 2, 3, 4, 5]) chats[n - 1]!.unread = 1;
      fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats });
      const client = createWhatsappBrowserClient(page, quick());
      await expect(client.sync()).resolves.toMatchObject({ opened: 5 });
      for (const n of [1, 2, 3, 4, 5]) {
        expect(fixture.opened().has(PERSON(n))).toBe(false);
        expect(client.view().setAside!(RECORD(n))).toEqual([]);
        expect(client.view().pageChats!().find((c) => c.jid === RECORD(n))?.readAt).toBeUndefined();
      }
    }, 60_000);

    it('stops the account for a chat list of another form', async () => {
      fixture.changeListForm();
      await expect(createWhatsappBrowserClient(page, quick()).sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(fixture.opened().size).toBe(0);
    }, 60_000);
  });

  // Value: protects=media comes from the real page form (an image's blob in image-thumb), a document that has no blob
  // fails only its own download, and none of them is "Brief needs an update"; fails_when=the client waits for a
  // fixture-only attribute; why_new=first real app import 2026-12-06; seam=none
  it('downloads an image from its blob and fails a document that the page holds no bytes for', async () => {
    const chats = defaultWhatsappChats(NOW);
    chats[0]!.messages.push({
      id: 'DOC1',
      at: NOW - 60_000,
      kind: 'document',
      senderName: 'Ana',
      media: { mime: 'application/pdf', filename: 'plan.pdf', bytes: Buffer.from('pdf') },
    });
    fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats });
    const client = createWhatsappBrowserClient(page, options());
    await client.sync();
    const out = mkdtempSync(join(tmpdir(), 'brief-whatsapp-media-'));
    try {
      await client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'photo'));
      expect(readFileSync(join(out, 'photo'), 'utf8')).toBe('fixture-png-bytes');
      const started = Date.now();
      await expect(
        client.media.mediaDownload(chats[0]!.jid.replace('@c.us', '@s.whatsapp.net'), 'DOC1', join(out, 'doc')),
      ).rejects.toMatchObject({
        code: 'whatsapp-media-unavailable',
      });
      expect(Date.now() - started).toBeLessThan(4_000);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  it('never opens a chat that shows an unread count: not to sync, not for older history, not for media', async () => {
    const DEE = '15550005555@s.whatsapp.net';
    const chats = defaultWhatsappChats(NOW);
    chats.find((c) => c.name === 'Dee')!.unread = 2;
    fixture = createWhatsappWebFixture({ number: () => paired, now: NOW, chats });
    const client = createWhatsappBrowserClient(page, options());
    // No `open` choice: the collector's own rule keeps the unread chat closed.
    await client.sync();
    expect(fixture.opened().has('15550005555@c.us')).toBe(false);
    expect(fixture.opened().size).toBeGreaterThan(0);
    expect(client.view().pageChats!().find((c) => c.jid === DEE)?.readAt).toBeUndefined();
    await expect(client.olderHistory(DEE, 1)).rejects.toMatchObject({ code: 'whatsapp-chat-unread' });
    await expect(client.media.mediaDownload(DEE, 'DEE1', join(tmpdir(), 'brief-never-written'))).rejects.toMatchObject({
      code: 'whatsapp-chat-unread',
    });
    expect(fixture.opened().has('15550005555@c.us')).toBe(false);
  }, 60_000);
});
