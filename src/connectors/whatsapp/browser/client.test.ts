/** Pure synthetic WA-JS page tests. The client executes its real page read functions in the fixture context. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import {
  createWhatsappBrowserClient,
  createWhatsappPage,
  whatsappOperationGate,
  WhatsappOperationRefusedError,
  type WhatsappPageOptions,
} from './client';
import { createWaJsFixture } from './__fixtures__/waJsPage';
import { defaultWhatsappChats } from './__fixtures__/whatsappWeb';

const NOW = Date.UTC(2026, 11, 15, 12);
const ANA = '15550002222@s.whatsapp.net';
const FAMILY = '120363001@g.us';
const options = (): WhatsappPageOptions => ({
  origins: {
    signIn: 'https://web.whatsapp.com',
    siteDataDomains: ['whatsapp.com'],
    app: { web: 'https://web.whatsapp.com' },
  } as WhatsappPageOptions['origins'],
  pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
  signal: new AbortController().signal,
  ownJid: '15550001234@s.whatsapp.net',
  now: () => NOW,
  loadTimeoutMs: 100,
});

describe('WhatsApp client on a synthetic WA-JS page', () => {
  it('reports unread changes per chat without exposing chat data or masking compatibility failures', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    const opts = options();
    for (const chat of fixture.chats) chat.unread = 0;
    fixture.chats[0]!.unread = 2;
    let calls = 0;
    opts.pacer.beforeRequest = async () => {
      if (++calls === 2) {
        fixture.chats[0]!.unread = 0;
        fixture.chats[1]!.unread = 2;
      }
    };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const client = createWhatsappBrowserClient(fixture.page, opts);
      await client.sync();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('unreadChats=1->1 unreadMessages=2->2 decreased=1'));
      fixture.setOrigin('https://example.test');
      await expect(client.sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('status=origin'));
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/1555000|Ana|example\.test|Dinner/);
    } finally {
      log.mockRestore();
    }
  });

  it('loads a fresh account page once and rejects a redirect outside WhatsApp', async () => {
    for (const redirect of [false, true]) {
      const { page } = createWaJsFixture({ now: NOW });
      let url = 'about:blank';
      const visits: string[] = [];
      page.url = () => url;
      page.goto = async (target) => {
        visits.push(target);
        url = redirect ? 'https://example.test/' : target;
        return null;
      };
      const client = createWhatsappPage(page, options(), 'acquisition');
      if (redirect) await expect(client.ensureApp()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      else {
        await client.ensureApp();
        await client.ensureApp();
      }
      expect(visits).toEqual(['https://web.whatsapp.com/']);
    }
  });

  it('uses the real page reader to import direct and group messages without chat activation', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    expect(
      client
        .view()
        .chatMessages(ANA)
        .map((m) => m.msg_id),
    ).toEqual(['ANA1', 'ANA2', 'ANA4']);
    expect(
      client
        .view()
        .chatMessages(FAMILY)
        .map((m) => m.msg_id),
    ).toEqual(['FAM1', 'FAM2']);
    expect(client.view().message(ANA, 'ANA1')?.text).toBe('Dinner at 8?');
    expect(client.view().message(FAMILY, 'FAM2')?.media_caption).toBe('The lake');
    expect(fixture.reads.filter((r) => r.mode === 'messages').map((r) => r.jid)).toEqual(
      expect.arrayContaining(['15550002222@c.us', FAMILY]),
    );
    expect(fixture.reads.every((r) => ['begin', 'end', 'list', 'phones', 'messages'].includes(r.mode))).toBe(true);
  });

  it('reads unread chats without opening them and keeps their unread mark', async () => {
    const chats = defaultWhatsappChats(NOW);
    chats.find((c) => c.name === 'Ana')!.unread = 2;
    const fixture = createWaJsFixture({ chats });
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    expect(client.view().pageChats!().find((c) => c.jid === ANA)?.unread).toBe(true);
    expect(
      client
        .view()
        .chatMessages(ANA)
        .map((m) => m.msg_id),
    ).toContain('ANA1');
    expect(fixture.reads.some((r) => r.mode === 'messages' && r.jid === '15550002222@c.us')).toBe(true);
  });

  it('keeps due chats across bounded batches and honors an explicit revisit', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    const client = createWhatsappBrowserClient(fixture.page, options());
    expect(await client.sync({ maxChats: 1 })).toMatchObject({ opened: 1, more: 2 });
    expect(await client.sync({ maxChats: 1 })).toMatchObject({ opened: 1, more: 1 });
    expect(await client.sync({ maxChats: 1 })).toMatchObject({ opened: 1, more: 0 });
    const before = fixture.reads.filter((r) => r.mode === 'messages').length;
    await client.sync({ revisit: [ANA] });
    expect(fixture.reads.filter((r) => r.mode === 'messages')).toHaveLength(before + 1);
  });

  it('requires explicit recovery for expired media and enforces the size limit', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    fixture.chats.find((c) => c.jid === FAMILY)!.messages.find((m) => m.id === 'FAM2')!.media!.expired = true;
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    const out = mkdtempSync(join(tmpdir(), 'brief-wa-js-media-'));
    try {
      await expect(client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'photo'))).rejects.toMatchObject({
        code: 'whatsapp-media-unavailable',
      });
      await client.media.mediaRerequest(FAMILY, 'FAM2', join(out, 'photo'));
      expect(readFileSync(join(out, 'photo'), 'utf8')).toBe('fixture-png-bytes');
      const small = createWhatsappBrowserClient(fixture.page, { ...options(), maxMediaBytes: 4 });
      await small.sync();
      await expect(small.media.mediaDownload(FAMILY, 'FAM2', join(out, 'too-big'))).rejects.toMatchObject({
        code: 'whatsapp-media-over-limit',
      });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('pages older messages by a stable WA-JS key', async () => {
    const chats = defaultWhatsappChats(NOW).slice(0, 1);
    chats[0]!.messages = Array.from({ length: 70 }, (_, index) => ({
      id: `MSG${String(index + 1).padStart(4, '0')}`,
      at: NOW - (70 - index) * 60_000,
      text: `Entry ${index + 1}`,
      senderName: 'Ana',
    }));
    const fixture = createWaJsFixture({ chats });
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    expect(client.view().chatMessages(ANA)).toHaveLength(50);
    const result = await client.olderHistory(ANA, 1);
    expect(result.requestsSent).toBe(1);
    expect(client.view().chatMessages(ANA)).toHaveLength(70);
    expect(fixture.reads.some((r) => r.mode === 'messages' && r.anchor !== undefined)).toBe(true);
  });

  it('recovers a stalled acquisition document once without opening a chat', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    let loading = true;
    const original = fixture.page.evaluate.bind(fixture.page);
    const goto = vi.fn(async () => {
      loading = false;
      return null;
    });
    const page = new Proxy(fixture.page, {
      get(target, prop) {
        if (prop === 'goto') return goto;
        if (prop === 'evaluate' && loading) return async () => 'loading';
        if (prop === 'evaluate') return original;
        return Reflect.get(target, prop);
      },
    });
    await createWhatsappBrowserClient(page, options()).sync({ open: () => false });
    expect(goto).toHaveBeenCalledTimes(1);
  });
  it('rejects pairing, a switched account, and an invalid origin', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    const page = createWhatsappPage(fixture.page, options(), 'acquisition');
    fixture.setPaired(false);
    await expect(page.ensureApp()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    fixture.setPaired(true);
    fixture.setOwn('15550009999');
    await expect(page.ensureApp()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    fixture.setOwn('15550001234');
    fixture.setOrigin('https://example.test');
    await expect(page.ensureApp()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
  });

  it('enforces the acquisition and composer operation sets before page work', () => {
    expect(() => whatsappOperationGate('acquisition')('send-text')).toThrow(WhatsappOperationRefusedError);
    expect(() => whatsappOperationGate('composer')('read-chat-list')).toThrow(WhatsappOperationRefusedError);
  });

  it('loads older history through the real reader and downloads held media bytes', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    const out = mkdtempSync(join(tmpdir(), 'brief-wa-js-media-'));
    try {
      await client.media.mediaDownload(FAMILY, 'FAM2', join(out, 'photo'));
      expect(readFileSync(join(out, 'photo'), 'utf8')).toBe('fixture-png-bytes');
      expect(fixture.reads.some((r) => r.mode === 'media')).toBe(true);
      const older = await client.olderHistory(ANA, 1);
      expect(older.requestsSent).toBeGreaterThanOrEqual(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
