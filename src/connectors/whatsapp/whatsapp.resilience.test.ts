/**
 * WhatsApp in the item resilience suite (make-source-imports-resilient 10.2 to 10.4, D7, D13). The real driver
 * (`runWhatsappSpec`), the real connector and the browser client read the fixture WhatsApp Web in a test Chromium, and
 * the real ingestion commits to a database in memory.
 *
 * The fixture account has 3 chats that Brief imports: Dee (1 message), Family (2 messages) and Ana (3 messages). A
 * message is the item and a chat is the container. WhatsApp Web has no read of 1 message: a message row that the page
 * never gives in a usable form (its time never appears) is the dead item. A row whose key names another chat belongs
 * to that chat's read: it is not an item of the open chat (review S4).
 */
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { open } from '../../db';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { activateWhatsapp, whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { whatsappNativeKey } from '../../source/contract';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { runWhatsappSpec, type WhatsappSourceSpec } from '../../main/whatsappSourceDriver';
import { createWhatsappBrowserClient, heldWhatsappPage } from './browser/client';
import {
  createWhatsappWebFixture,
  type WaFixtureChat,
  type WaFixtureMessageFault,
  type WhatsappWebFixture,
} from './browser/__fixtures__/whatsappWeb';

const DAY = 86_400_000;
const NUMBER = '15550001234';
const OWN_JID = `${NUMBER}@s.whatsapp.net`;
const ANA = '15550002222@c.us';
const FAMILY = '120363001@g.us';
const DEE = '15550005555@c.us';
/** The messages that Brief imports from the default fixture account. */
const HELD = 6;

const browser = useBrowserFixture();
// A chat that does not open waits for the page on each of its 2 tries: the suite's faults need more than 5 s.
vi.setConfig({ testTimeout: 60_000 });

type WhatsappSetup = ResilienceSetup & {
  fixture: WhatsappWebFixture;
  reasons(): string[];
  /** Waits until the page's chat list shows `text`: the page updates its list itself. */
  listShows(text: string): Promise<void>;
};

/**
 * 1 WhatsApp account on the fixture pages. `apply` gives the fixture its faults before the first run. Each run is 1
 * check of the driver, with the suite's clock.
 */
async function whatsappSetup(
  clock: ResilienceClock,
  apply: (fixture: WhatsappWebFixture) => void = () => undefined,
  o: { chats?: WaFixtureChat[] } = {},
): Promise<WhatsappSetup> {
  const fixture = createWhatsappWebFixture({
    number: () => NUMBER,
    now: Date.now(),
    ...(o.chats ? { chats: o.chats } : {}),
  });
  apply(fixture);
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateWhatsapp(db, {
    e164: `+${NUMBER}`,
    rebind: true,
    ownJid: OWN_JID,
    lowerBound: clock.now() - 365 * DAY,
    now: clock.now(),
  });
  const spec = (): WhatsappSourceSpec => ({
    kind: 'whatsapp',
    sourceAccount: { ...account, generation: getSourceConnection(db, account.id).generation },
    storeDir: join(tmpdir(), 'brief-whatsapp-resilience-unused'),
    storeEpoch: whatsappStoreFor(db, account.id)!.epoch,
    ownJid: OWN_JID,
    backfillDays: 365,
    step: 'messages',
    browser: {
      endpoint: '',
      account: { provider: 'whatsapp', accountKey: account.key },
      origins: browser.origins('whatsapp'),
    },
  });
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'whatsapp' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(() => {
        const s = spec();
        return runWhatsappSpec(db, s, {
          signal,
          region: 'US',
          filesRoot: join(tmpdir(), 'brief-whatsapp-resilience-unused'),
          now: clock.now,
          source: createWhatsappBrowserClient(page, {
            origins: browser.origins('whatsapp'),
            pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
            signal,
            ownJid: OWN_JID,
            // A chat that does not open fails after this wait, on each of its 2 tries.
            loadTimeoutMs: 1_500,
            held: heldWhatsappPage(s.sourceAccount.id, s.sourceAccount.generation),
          }),
        });
      }, browserAccount),
    heal: () => fixture.heal(),
    listShows: async (text) => {
      await page.waitForFunction(
        (t: string) =>
          (
            globalThis as unknown as { document: { querySelector(q: string): { textContent: string | null } | null } }
          ).document
            .querySelector('#pane-side')
            ?.textContent?.includes(t) ?? false,
        text,
      );
    },
    reasons: () =>
      db
        .prepare('SELECT kind, reason_code FROM source_set_aside_items WHERE account_id=? ORDER BY kind, item_key')
        .all(account.id)
        .map((row) => {
          const r = row as { kind: string; reason_code: string };
          return `${r.kind}:${r.reason_code}`;
        }),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    expected: { stored: HELD - 1, kind: 'message', containerKind: 'chat' },
  };
}

const stored = (s: ResilienceSetup): number =>
  s.db
    .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
    .pluck()
    .get(s.accountId) as number;
const messageIds = (s: ResilienceSetup, chat: string): string[] =>
  s.db
    .prepare('SELECT message_id FROM whatsapp_messages WHERE chat_jid=? ORDER BY message_id')
    .pluck()
    .all(chat.replace('@c.us', '@s.whatsapp.net')) as string[];

/** The fixture fault of each fault of the suite. */
function applyFault(fixture: WhatsappWebFixture, fault: ResilienceFault): void {
  if (fault === 'bad-item') fixture.breakMessage(ANA, 'ANA1', 'no-time');
  else if (fault === 'dead-item') fixture.breakMessage(ANA, 'ANA4', 'no-time');
  // Dee is the newest chat: it is opened first, so its healed read is a new open.
  else if (fault === 'item-returns') fixture.breakMessage(DEE, 'DEE1', 'no-time');
  else if (fault === 'dead-container') fixture.refuseOpen(DEE);
  else fixture.changeListForm();
}

sourceItemResilienceSuite({
  source: 'whatsapp',
  containers: true,
  optional: {
    // A message whose time never appears: the due read of its chat sets it aside again.
    'item-still-fails': { setup: (clock) => whatsappSetup(clock, (f) => f.breakMessage(ANA, 'ANA1', 'no-time')) },
    'held-refresh-fails': {
      async setup(clock) {
        const s = await whatsappSetup(clock);
        let changed = false;
        return {
          ...s,
          // A held message gets another form, and a new message makes its chat due, so the next check reads it again.
          refreshFails: () => {
            s.fixture.breakMessage(ANA, 'ANA1', 'no-time');
            s.fixture.add(ANA, { id: 'ANA7', at: Date.now() - 20_000, text: 'Again', senderName: 'Ana' });
            changed = true;
            return whatsappNativeKey('15550002222@s.whatsapp.net', 'ANA1');
          },
          // The page updates its chat list itself: the next check waits until the list shows the new message.
          run: async () => {
            if (changed) await s.listShows('Again');
            return s.run();
          },
          expected: { ...s.expected, stored: HELD },
        };
      },
    },
  },
  async setup(fault, clock) {
    const s = await whatsappSetup(clock, (fixture) => applyFault(fixture, fault));
    // A chat list of another form stores nothing.
    if (fault === 'bad-page') return { ...s, expected: { ...s.expected, stored: 0 } };
    return s;
  },
});

describe('WhatsApp message faults (make-source-imports-resilient 10.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };

  it('stores every message of the account when nothing fails', async () => {
    const s = await whatsappSetup(clock);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(stored(s)).toBe(HELD);
      expect(s.reasons()).toEqual([]);
    } finally {
      s.close?.();
    }
  }, 60_000);

  it.each([
    ['a message with no time', ANA, 'ANA1', 'no-time'],
    ['a group message with no participant', FAMILY, 'FAM1', 'no-participant'],
    ['a reaction of an unknown form', ANA, 'ANA2', 'unknown-reaction'],
    ['a reaction bubble with no list', ANA, 'ANA2', 'no-reaction-list'],
  ] as const)(
    'sets aside 1 message for %s, stores the other messages of its chat and commits the chat',
    async (_name, chat, id, fault: WaFixtureMessageFault) => {
      const s = await whatsappSetup(clock, (f) => f.breakMessage(chat, id, fault));
      try {
        expect(await s.run()).toEqual({ state: 'completed' });
        expect(s.reasons()).toEqual(['message:whatsapp-message-unreadable']);
        expect(stored(s)).toBe(HELD - 1);
        expect(messageIds(s, chat)).not.toContain(id);
        // The chat's mark is committed: the next check does not open it again.
        const opened = fixture(s).opened().get(chat);
        expect(await s.run()).toEqual({ state: 'completed' });
        expect(fixture(s).opened().get(chat)).toBe(opened);
      } finally {
        s.close?.();
      }
    },
    60_000,
  );

  // Value: protects=a row of another chat is never an item of the open chat; fails_when=such a row is set aside under
  // the open chat's key, which no read can restore, and 4 leftover rows of the previous chat stop the account;
  // why_new=review S4; seam=WhatsappBrowserClient.sync
  it("drops the rows of another chat, sets none aside, and stores the open chat's own messages", async () => {
    const one = await whatsappSetup(clock, (f) => f.breakMessage(ANA, 'ANA4', 'other-chat'));
    try {
      expect(await one.run()).toEqual({ state: 'completed' });
      expect(one.reasons()).toEqual([]);
      expect(messageIds(one, ANA)).not.toContain('ANA4');
      expect(stored(one)).toBe(HELD - 1);
    } finally {
      one.close?.();
    }
    const now = Date.now();
    const big = await whatsappSetup(
      clock,
      (f) => {
        for (const id of ['BIG7', 'BIG8', 'BIG9', 'BIG10']) f.breakMessage(BIG, id, 'other-chat');
      },
      { chats: [bigChat(now, 10)] },
    );
    try {
      expect(await big.run()).toEqual({ state: 'completed' });
      expect(big.reasons()).toEqual([]);
      expect(messageIds(big, BIG)).toHaveLength(6);
    } finally {
      big.close?.();
    }
  }, 60_000);

  // Value: protects=a few odd messages among many do not stop the account; fails_when=the tally counts only the odd
  // rows; why_new=review M1; seam=WhatsappBrowserClient.sync
  it('keeps the account going when 4 of the 30 messages that a chat shows have another form', async () => {
    const s = await whatsappSetup(
      clock,
      (f) => {
        for (const id of ['BIG27', 'BIG28', 'BIG29', 'BIG30']) f.breakMessage(BIG, id, 'no-time');
      },
      { chats: [bigChat(Date.now(), 30)] },
    );
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(s.reasons()).toEqual(Array(4).fill('message:whatsapp-message-unreadable'));
      expect(messageIds(s, BIG)).toHaveLength(26);
    } finally {
      s.close?.();
    }
  }, 60_000);

  // Value: protects=a row with no usable key that the page gives again keeps 1 row; fails_when=its key names its place
  // in the open chat, which moves when a new message arrives; why_new=review S5; seam=WhatsappBrowserClient.sync
  it('gives a row with no usable key the same set-aside key at each read', async () => {
    const keys = async (newer: boolean): Promise<string[]> => {
      const s = await whatsappSetup(clock, (f) => {
        f.breakMessage(ANA, 'ANA2', 'no-key');
        // An older message before it moves it to another place of the open chat.
        if (newer) f.chat(ANA).messages.unshift({ id: 'ANA0', at: Date.now() - 400 * 60_000, text: 'Older' });
      });
      try {
        await s.run();
        return s.db
          .prepare("SELECT item_key FROM source_set_aside_items WHERE account_id=? AND item_key LIKE 'page:%'")
          .pluck()
          .all(s.accountId) as string[];
      } finally {
        s.close?.();
      }
    };
    const first = await keys(false);
    expect(first).toHaveLength(1);
    expect(await keys(true)).toEqual(first);
  }, 60_000);

  it('stops the account when most messages of a check have another form, and sets none aside', async () => {
    const s = await whatsappSetup(clock, (f) => {
      f.breakMessage(ANA, 'ANA1', 'no-time');
      f.breakMessage(ANA, 'ANA2', 'no-time');
      f.breakMessage(ANA, 'ANA4', 'no-time');
      f.breakMessage(FAMILY, 'FAM1', 'no-participant');
    });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'needs-update' });
      expect(s.reasons()).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  }, 60_000);
});

const fixture = (s: ResilienceSetup): WhatsappWebFixture => (s as WhatsappSetup).fixture;

/** A direct chat with `count` messages, BIG1 the oldest, 1 minute apart, the newest 1 hour before `now`. */
const BIG = '15550007777@c.us';
function bigChat(now: number, count: number): WaFixtureChat {
  return {
    jid: BIG,
    name: 'Big',
    messages: Array.from({ length: count }, (_, i) => ({
      id: `BIG${i + 1}`,
      at: Math.floor((now - 3_600_000 - (count - i) * 60_000) / 60_000) * 60_000,
      text: `Note ${i + 1}`,
      senderName: 'Big',
    })),
  };
}

describe('WhatsApp set-aside retries (make-source-imports-resilient 10.4)', () => {
  it('reads a chat that did not open again at a later check, and it leaves the list', async () => {
    let time = Date.UTC(2026, 0, 1);
    const clock: ResilienceClock = { now: () => time };
    const s = await whatsappSetup(clock, (f) => f.refuseOpen(DEE));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(s.reasons()).toEqual(['chat:whatsapp-chat-unreadable']);
      expect(messageIds(s, DEE)).toEqual([]);
      // Due, and it still does not open: it stays in the list.
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(s.reasons()).toEqual(['chat:whatsapp-chat-unreadable']);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(s.reasons()).toEqual([]);
      expect(messageIds(s, DEE)).toEqual(['DEE1']);
      expect(stored(s)).toBe(HELD);
    } finally {
      s.close?.();
    }
  }, 90_000);

  // Value: protects=a set-aside message costs 1 try a day; fails_when=each visit of its chat records it again, also
  // before its wait ends; why_new=review S8; seam=WhatsappWebConnector
  it('does not record a set-aside message again when its chat is read before the wait ends', async () => {
    let time = Date.UTC(2026, 0, 1);
    const clock: ResilienceClock = { now: () => time };
    const s = await whatsappSetup(clock, (f) => f.breakMessage(ANA, 'ANA1', 'no-time'));
    const tries = () =>
      s.db.prepare("SELECT tries FROM source_set_aside_items WHERE kind='message'").pluck().get() as number;
    try {
      await s.run();
      expect(tries()).toBe(1);
      // A new message makes the chat due before the message's wait ends: the chat is read, and ANA1 is still odd.
      fixture(s).add(ANA, { id: 'ANA8', at: Date.now() - 30_000, text: 'Later', senderName: 'Ana' });
      await (s as WhatsappSetup).listShows('Later');
      time += 60_000;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(messageIds(s, ANA)).toContain('ANA8');
      expect(tries()).toBe(1);
    } finally {
      s.close?.();
    }
  }, 60_000);

  // Value: protects=a due chat that a check cannot open keeps its turn; fails_when=the driver takes every due item at
  // the start of a check, which moves its next try, also for a chat that the check does not open; why_new=review S6;
  // seam=runWhatsappSpec
  it('does not take a due chat that the check does not open', async () => {
    let time = Date.UTC(2026, 0, 1);
    const clock: ResilienceClock = { now: () => time };
    const s = await whatsappSetup(clock, (f) => f.refuseOpen(DEE));
    const nextTry = () =>
      s.db.prepare("SELECT next_try_at FROM source_set_aside_items WHERE kind='chat'").pluck().get() as number;
    try {
      await s.run();
      const before = nextTry();
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      // The chat shows an unread count now: the check never opens it.
      fixture(s).markUnread(DEE, 1);
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(nextTry()).toBe(before);
    } finally {
      s.close?.();
    }
  }, 60_000);

  it('does not read a set-aside chat again before its wait ends', async () => {
    let time = Date.UTC(2026, 0, 1);
    const clock: ResilienceClock = { now: () => time };
    const s = await whatsappSetup(clock, (f) => f.breakMessage(DEE, 'DEE1', 'no-time'));
    try {
      await s.run();
      const opened = fixture(s).opened().get(DEE);
      s.heal?.();
      time += 60_000;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(fixture(s).opened().get(DEE)).toBe(opened);
      expect(s.reasons()).toEqual(['message:whatsapp-message-unreadable']);
      time += SET_ASIDE_MAX_WAIT_MS;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(fixture(s).opened().get(DEE)).toBe((opened ?? 0) + 1);
      expect(messageIds(s, DEE)).toEqual(['DEE1']);
      expect(s.reasons()).toEqual([]);
    } finally {
      s.close?.();
    }
  }, 60_000);
});
