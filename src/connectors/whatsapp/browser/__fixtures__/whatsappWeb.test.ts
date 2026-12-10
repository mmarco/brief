/**
 * The fixture WhatsApp Web's controls that the Electron specs use (add-browser-session-sources task 17.8), and its
 * fault hooks for the item resilience suite (make-source-imports-resilient 10.1).
 */
import { describe, expect, it } from 'vitest';
import type { FixtureReply } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import {
  createWhatsappWebFixture,
  numberedWhatsappChats,
  WA_FIXTURE_OTHER_CHAT,
  type WhatsappWebFixture,
} from './whatsappWeb';

const NOW = Date.UTC(2026, 11, 7, 12);
const ANA = '15550002222@c.us';
const FAMILY = '120363001@g.us';

function get(fixture: WhatsappWebFixture, path: string): Promise<FixtureReply> {
  return Promise.resolve(
    fixture.route({
      provider: 'whatsapp',
      app: 'web',
      method: 'GET',
      path,
      headers: {},
      body: '',
    } as unknown as Parameters<typeof fixture.route>[0]) as Promise<FixtureReply> | FixtureReply,
  );
}

const unescape = (text: string): string => text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(+code));

/** The React property `msg` of each row of an open chat, by message id. */
async function rows(fixture: WhatsappWebFixture, jid: string): Promise<Map<string, Record<string, unknown>>> {
  const html = String((await get(fixture, `/__fixture/wa/open?jid=${encodeURIComponent(jid)}`)).body);
  const out = new Map<string, Record<string, unknown>>();
  for (const [, raw] of html.matchAll(/data-fixture-msg="([^"]*)"/g)) {
    const msg = JSON.parse(unescape(raw!)) as Record<string, unknown>;
    out.set(String(msg.id), msg);
  }
  return out;
}

async function openHtml(fixture: WhatsappWebFixture, jid: string): Promise<string> {
  return unescape(String((await get(fixture, `/__fixture/wa/open?jid=${encodeURIComponent(jid)}`)).body));
}

async function listHtml(fixture: WhatsappWebFixture): Promise<string> {
  return (JSON.parse(String((await get(fixture, '/__fixture/wa/list')).body)) as { html: string }).html;
}

describe('holdMedia', () => {
  it('holds each media download until the hold ends, and serves its bytes then', async () => {
    const fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW });
    const media = () => get(fixture, '/__fixture/wa/media?id=FAM2');

    fixture.holdMedia(true);
    let answered: FixtureReply | null = null;
    const held = media().then((reply) => (answered = reply));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(answered).toBeNull();
    expect(fixture.mediaServed().get('FAM2')).toBe(1);

    fixture.holdMedia(false);
    await held;
    expect(answered).toMatchObject({ type: 'image/png' });
    expect(Buffer.from((answered as unknown as FixtureReply).body as Buffer).toString()).toBe('fixture-png-bytes');
    // No hold: the download answers at once.
    expect(await media()).toMatchObject({ type: 'image/png' });
  });
});

// Value: protects=the fixture gives each item fault of the resilience suite to 1 row or 1 chat only, and heals it;
// fails_when=a fault touches other rows, or heal leaves a fault; why_new=make-source-imports-resilient 10.1; seam=none
describe('the fault hooks (make-source-imports-resilient 10.1)', () => {
  it('gives 1 row no time, no participant or another chat, and the other rows stay as they are', async () => {
    const fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW });
    fixture.breakMessage(ANA, 'ANA1', 'no-time');
    fixture.breakMessage(ANA, 'ANA4', 'other-chat');
    fixture.breakMessage(FAMILY, 'FAM1', 'no-participant');
    const ana = await rows(fixture, ANA);
    expect(ana.get('ANA1')).not.toHaveProperty('t');
    expect(ana.get('ANA2')).toHaveProperty('t');
    expect(ana.get('ANA4')).toMatchObject({ remote: WA_FIXTURE_OTHER_CHAT });
    expect(ana.get('ANA2')).toMatchObject({ remote: ANA });
    const family = await rows(fixture, FAMILY);
    expect(family.get('FAM1')).toMatchObject({ participant: null });
    expect(family.get('FAM2')).toMatchObject({ participant: '15550003333@c.us' });
  });

  it('gives 1 row a reaction of an unknown form, or a reaction bubble with no list', async () => {
    const fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW });
    fixture.breakMessage(ANA, 'ANA2', 'unknown-reaction');
    expect(await openHtml(fixture, ANA)).toContain('"senderUserJid":"15550002222@newsletter"');
    fixture.breakMessage(ANA, 'ANA2', 'no-reaction-list');
    // ANA1 has no reaction: the fault gives it a bubble.
    fixture.breakMessage(ANA, 'ANA1', 'no-reaction-list');
    const html = await openHtml(fixture, ANA);
    expect(html.match(/data-testid="reaction-bubble"/g)).toHaveLength(2);
    expect(html).not.toContain('data-fixture-reactions');
  });

  it('refuses to open a chat, and changes the form of the chat list rows', async () => {
    const fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW });
    fixture.refuseOpen(ANA);
    const list = await listHtml(fixture);
    expect(list.match(/data-fixture-dead="1"/g)).toHaveLength(1);
    expect(list).toMatch(/data-fixture-chat="15550002222@c.us"[^>]*data-fixture-dead="1"/);
    fixture.changeListForm();
    const changed = await listHtml(fixture);
    expect(changed).not.toContain('cell-frame-container');
    expect(changed).toContain('cell-frame-v2');
  });

  it('heals every fault, the dead rows of the option too', async () => {
    const fixture = createWhatsappWebFixture({ number: () => '15550001234', now: NOW, deadRows: [FAMILY] });
    fixture.breakMessage(ANA, 'ANA1', 'no-time');
    fixture.refuseOpen(ANA);
    fixture.changeListForm();
    fixture.heal();
    const list = await listHtml(fixture);
    expect(list).not.toContain('data-fixture-dead');
    expect(list).toContain('cell-frame-container');
    expect((await rows(fixture, ANA)).get('ANA1')).toHaveProperty('t');
  });

  it('gives a numbered account of direct chats, the newest first, each with 1 message', () => {
    const chats = numberedWhatsappChats(NOW, 10);
    expect(chats).toHaveLength(10);
    expect(new Set(chats.map((c) => c.jid)).size).toBe(10);
    expect(chats[0]).toMatchObject({ jid: '15550010001@c.us', messages: [{ id: 'NUM1' }] });
    expect(chats[9]!.messages[0]!.at).toBeLessThan(chats[0]!.messages[0]!.at);
  });
});
