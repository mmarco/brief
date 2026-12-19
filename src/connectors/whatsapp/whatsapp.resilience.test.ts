/** Resilience of the real WhatsApp client against synthetic WA-JS history and message faults. */
import { describe, expect, it } from 'vitest';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
import { createWhatsappBrowserClient, type WhatsappPageOptions } from './browser/client';
import { createWaJsFixture } from './browser/__fixtures__/waJsPage';
import { defaultWhatsappChats, numberedWhatsappChats } from './browser/__fixtures__/whatsappWeb';

const NOW = Date.UTC(2026, 11, 15, 12);
const ANA = '15550002222@s.whatsapp.net';
const FAMILY = '120363001@g.us';
const DEE = '15550005555@s.whatsapp.net';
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
});

describe('WhatsApp WA-JS read resilience', () => {
  it('sets aside a message with incomplete body evidence while keeping the other messages', async () => {
    const chats = defaultWhatsappChats(NOW);
    chats[0]!.messages[0]!.omitField = true;
    const fixture = createWaJsFixture({ chats });
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    expect(client.view().message(ANA, 'ANA1')).toBeUndefined();
    expect(
      client
        .view()
        .chatMessages(ANA)
        .map((m) => m.msg_id),
    ).toEqual(['ANA2', 'ANA4']);
    expect(client.view().setAside!(ANA)).toMatchObject([{ kind: 'message', code: 'whatsapp-message-unreadable' }]);
    expect(client.view().chatMessages(FAMILY)).toHaveLength(2);
    chats[0]!.messages[0]!.omitField = false;
    await client.sync({ revisit: [ANA] });
    expect(client.view().message(ANA, 'ANA1')?.text).toBe('Dinner at 8?');
    expect(client.view().setAside!(ANA)).toEqual([]);
  });

  it('sets aside an unavailable chat without losing healthy chats and retries it later', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    fixture.setHistoryFailure('15550005555@c.us', true);
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    expect(client.view().setAside!(DEE)).toMatchObject([{ kind: 'chat', code: 'whatsapp-chat-unreadable' }]);
    expect(client.view().chatMessages(FAMILY)).toHaveLength(2);
    fixture.setHistoryFailure('15550005555@c.us', false);
    await client.sync({ revisit: [DEE] });
    expect(
      client
        .view()
        .chatMessages(DEE)
        .map((m) => m.msg_id),
    ).toEqual(['DEE1']);
    expect(client.view().setAside!(DEE)).toEqual([]);
  });

  it('refuses widespread history failures and holds no failed chat reads', async () => {
    const fixture = createWaJsFixture({ chats: numberedWhatsappChats(NOW, 10) });
    for (const chat of fixture.chats.slice(0, 6)) fixture.setHistoryFailure(chat.jid, true);
    const client = createWhatsappBrowserClient(fixture.page, options());
    await expect(client.sync()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(client.view().pageChats!().filter((c) => c.readAt !== undefined)).toEqual([]);
  });

  it('keeps a pending outgoing message out of imported rows until acknowledged', async () => {
    const fixture = createWaJsFixture({ now: NOW });
    fixture.add('15550002222@c.us', { id: 'PENDING', at: NOW - 1000, text: 'On the way', fromMe: true, pending: true });
    const client = createWhatsappBrowserClient(fixture.page, options());
    await client.sync();
    expect(client.view().message(ANA, 'PENDING')).toBeUndefined();
    fixture.chats[0]!.messages.find((m) => m.id === 'PENDING')!.pending = false;
    await client.sync({ revisit: [ANA] });
    expect(client.view().message(ANA, 'PENDING')?.text).toBe('On the way');
  });
});
