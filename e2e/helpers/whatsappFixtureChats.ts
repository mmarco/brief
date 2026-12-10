/**
 * Chats that a spec adds to the fixture WhatsApp Web (add-browser-session-sources task 17.8), in place of the removed
 * WhatsApp helper fixture corpora. Add them while the pairing page shows (`connectWhatsappFixtureWith`), so the first import
 * reads them. Fixture mode only (`BRIEF_WHATSAPP_FIXTURE=1`). The fixture's media bytes cannot cross into main from a
 * spec, so these chats hold text only.
 */
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import {
  accountId,
  ANA,
  count,
  pairWhatsappFixture,
  whatsappFixture,
  type WhatsappFixtureMessage,
} from './whatsappSending';

const MINUTE = 60_000;

/** A message of the fixture WhatsApp Web with its quote and reactions (WaFixtureMessage without media). */
export type FixtureWhatsappMessage = WhatsappFixtureMessage & {
  quoted?: string;
  reactions?: Array<{ emoji: string; from: string }>;
};

/** A chat of the fixture WhatsApp Web, as `addChat` takes it. */
export interface FixtureWhatsappChat {
  jid: string;
  name: string;
  messages: FixtureWhatsappMessage[];
}

/**
 * The group "Weekend plans" of the removed `source-timelines` scenario, about a day before `nowMs`: the user asks about
 * Saturday, and Anna Lopez's answer (`weekend-confirmed`) quotes it; Ben reacts with a heart.
 */
export function weekendPlansChat(nowMs: number): FixtureWhatsappChat {
  const midday = Math.floor((nowMs - 86_400_000 + 17 * 3_600_000) / MINUTE) * MINUTE;
  return {
    jid: '120363555@g.us',
    name: 'Weekend plans',
    messages: [
      { id: 'weekend-original', at: midday - 2 * MINUTE, fromMe: true, text: 'Did we get a table for Saturday?' },
      {
        id: 'weekend-confirmed',
        at: midday + 42 * MINUTE,
        sender: '14155551234',
        senderName: 'Anna Lopez',
        text: 'I’ve booked a table for the group.',
        quoted: 'weekend-original',
        reactions: [{ emoji: '❤️', from: '14155552672' }],
      },
    ],
  };
}

/** Anna Lopez's number of the removed corpus: the iMessage fixture's Anna (+14155551234). */
export const ANNA_LOPEZ_PAGE = '14155551234@c.us';
/** Anna Lopez's chat as Brief stores it. */
export const ANNA_LOPEZ = '14155551234@s.whatsapp.net';

/**
 * Anna Lopez's direct chat of the removed corpus: `count` messages, 1 minute apart, the newest `newestMinutesAgo`
 * minutes before `nowMs`; every third one is the user's.
 */
export function annaLopezChat(nowMs: number, count = 12, newestMinutesAgo = 30): FixtureWhatsappChat {
  const at = (minutesAgo: number) => Math.floor((nowMs - minutesAgo * MINUTE) / MINUTE) * MINUTE;
  return {
    jid: ANNA_LOPEZ_PAGE,
    name: 'Anna Lopez',
    messages: Array.from({ length: count }, (_, i) => {
      const fromMe = i % 3 === 2;
      return {
        id: `ANNA${i + 1}`,
        at: at(newestMinutesAgo + count - 1 - i),
        text: `Anna message ${i + 1}`,
        ...(fromMe ? { fromMe: true } : { senderName: 'Anna Lopez' }),
      } as WhatsappFixtureMessage;
    }),
  };
}

/**
 * Add WhatsApp account through main's Connect, with `chats` added to the fixture WhatsApp Web while the pairing page
 * shows, and `beforePairing` run there too; then waits for the fixture's Ana chat. Returns the account id.
 */
export async function connectWhatsappFixtureWith(
  app: ElectronApplication,
  page: Page,
  profileDir: string,
  chats: readonly FixtureWhatsappChat[],
  beforePairing?: () => Promise<void>,
): Promise<string> {
  const connected = await pairWhatsappFixture(
    app,
    profileDir,
    () => page.evaluate(() => window.brief.connectConnector('whatsapp', {})),
    {
      beforePairing: async () => {
        for (const chat of chats) await whatsappFixture(app).addChat(chat);
        await beforePairing?.();
      },
    },
  );
  expect(connected.error).toBeUndefined();
  await expect.poll(() => accountId(profileDir), { timeout: 30_000 }).not.toBeNull();
  const account = accountId(profileDir)!;
  await expect
    .poll(
      () => count(profileDir, 'SELECT count(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?', account, ANA),
      { timeout: 120_000 },
    )
    .toBe(1);
  return account;
}
