/**
 * Gmail in the item resilience suite (make-source-imports-resilient 4.2, D13). The real driver (`runGmailSource`), the
 * real connector and the browser client read the fixture Gmail web app in a test Chromium, and the real ingestion
 * commits to a database in memory.
 *
 * The mailbox has 6 messages in 6 threads, and 1 list page holds 2 threads, so a walk takes several pages. The item
 * faults touch the third message. Gmail has no container: the import reads 1 search of the mailbox, and labels are
 * marks on a message, not parts whose read can fail apart from the others.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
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
import { runGmailSource } from '../../main/gmailSourceDriver';
import { createGmailBrowserClient } from './browser/client';
import {
  createGmailWebFixture,
  rawMessage,
  type GmailWebFixture,
  type GmailWebMessage,
  type GmailWebMessageFault,
} from './browser/__fixtures__/gmailWeb';

const EMAIL = 'fixture-user@gmail.com';
const DAY_MS = 86_400_000;
/** The message that the item faults touch: the first of the second list page. */
const FAULTY = '18c0000000000a03';

const browser = useBrowserFixture();

/** 6 messages, 1 for each thread, 1 to 6 days before `now`. */
function mailbox(now: number): GmailWebMessage[] {
  return Array.from({ length: 6 }, (_, i) => {
    const id = `18c0000000000a0${i + 1}`;
    const date = new Date(now - (i + 1) * DAY_MS);
    return {
      id,
      threadId: id,
      labelIds: ['INBOX'],
      internalDate: date.getTime(),
      snippet: `Note ${i + 1}`,
      raw: rawMessage({
        from: 'Dee Work <dee@example.com>',
        to: EMAIL,
        subject: `Note ${i + 1}`,
        text: `Note ${i + 1}`,
        date,
        messageId: `<${id}@fixture.example>`,
      }),
    };
  });
}

/** The Gmail fault of each fault of the suite. `bad-page` is a list of another form from the second page on. */
const FAULTS: Record<Exclude<ResilienceFault, 'bad-page' | 'dead-container'>, GmailWebMessageFault> = {
  'bad-item': 'list-entry',
  'dead-item': 'server-error',
  'item-returns': 'server-error',
};

/**
 * 1 Gmail account on the fixture pages. `faults` gives messages a fault; `listFrom` makes the list answer in another
 * form from that page on. `pageSize` is the threads of 1 list page (default 2).
 */
async function gmailSetup(
  clock: ResilienceClock,
  o: {
    faults?: Record<string, GmailWebMessageFault>;
    listFrom?: number;
    pageSize?: number;
    extra?: GmailWebMessage[];
  } = {},
): Promise<ResilienceSetup & { fixture: GmailWebFixture }> {
  const fixture = createGmailWebFixture({ email: EMAIL, messages: [...mailbox(clock.now()), ...(o.extra ?? [])] });
  for (const [id, fault] of Object.entries(o.faults ?? {})) fixture.setMessageFault(id, fault);
  if (o.listFrom !== undefined) fixture.setMalformed('list', { fromPage: o.listFrom });
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateGmail(db, EMAIL, 0);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'gmail' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runGmailSource(
            db,
            createGmailBrowserClient(page, {
              origins: browser.origins('google'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: EMAIL,
              pageSize: o.pageSize ?? 2,
              now: clock.now,
            }),
            account,
            { workDomains: [], signal, now: clock.now },
          ),
        browserAccount,
      ),
    heal: () => fixture.setMessageFault(FAULTY, null),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // The item faults lose 1 of 6 messages. The page fault keeps the 2 messages of the first page.
    expected: { stored: 5, kind: 'message' },
  };
}

/** A message received half an hour before the first run: each later run's history search, with its overlap, lists it again. */
const RECENT = '18c0000000000c01';

function recentMessage(now: number): GmailWebMessage {
  const date = new Date(now - 30 * 60_000);
  return {
    id: RECENT,
    threadId: RECENT,
    labelIds: ['INBOX'],
    internalDate: date.getTime(),
    snippet: 'Recent',
    raw: rawMessage({
      from: 'Dee Work <dee@example.com>',
      to: EMAIL,
      subject: 'Recent',
      text: 'Recent',
      date,
      messageId: `<${RECENT}@fixture.example>`,
    }),
  };
}

sourceItemResilienceSuite({
  source: 'gmail',
  containers: { none: 'Gmail reads 1 search of the mailbox; a label is a mark on a message, not a part' },
  optional: {
    // The message's raw download answers 503 for ever: the due read of it by id sets it aside again.
    'item-still-fails': { setup: (clock) => gmailSetup(clock, { faults: { [FAULTY]: 'server-error' } }) },
    'held-refresh-fails': {
      async setup(clock) {
        const s = await gmailSetup(clock, { extra: [recentMessage(clock.now())] });
        return {
          ...s,
          // The history search of the next run lists the held message again, and its raw download answers 503.
          refreshFails: () => {
            s.fixture.setMessageFault(RECENT, 'server-error');
            return RECENT;
          },
          expected: { ...s.expected, stored: 7 },
        };
      },
    },
  },
  async setup(fault, clock) {
    if (fault === 'bad-page')
      return { ...(await gmailSetup(clock, { listFrom: 1 })), expected: { stored: 2, kind: 'message' } };
    if (fault === 'dead-container') throw new Error('Gmail has no container');
    return gmailSetup(clock, { faults: { [FAULTY]: FAULTS[fault] } });
  },
});

describe('Gmail message faults (make-source-imports-resilient 4.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };
  const codes = (s: ResilienceSetup): string[] =>
    s.db
      .prepare('SELECT reason_code FROM source_set_aside_items WHERE account_id=? ORDER BY item_key')
      .pluck()
      .all(s.accountId) as string[];
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;

  it.each([
    ['a raw download that answers an HTML page', 'html', 'gmail-message-unreadable'],
    ['a raw download that is not a message', 'not-a-message', 'gmail-message-unreadable'],
    ['a list entry of another form', 'list-entry', 'gmail-message-unreadable'],
    ['a raw download that answers 503 for ever', 'server-error', 'gmail-message-unavailable'],
  ] as const)('sets aside 1 message for %s and stores the others', async (_name, fault, code) => {
    const s = await gmailSetup(clock, { faults: { [FAULTY]: fault } });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(codes(s)).toEqual([code]);
      expect(stored(s)).toBe(5);
    } finally {
      s.close?.();
    }
  });

  it('reads a message whose list entry had another form again by id, and stores it once it is healed', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await gmailSetup(later, { faults: { [FAULTY]: 'list-entry' } });
    try {
      await s.run();
      // Due, but still of another form: it stays in the list.
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(codes(s)).toEqual(['gmail-message-unreadable']);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(codes(s)).toEqual([]);
      expect(stored(s)).toBe(6);
    } finally {
      s.close?.();
    }
  });

  // Review M3: a thread entry of another form lists none of its messages. The thread is set aside by its id, and its
  // retry by id stores all 3 messages once the thread is healed.
  it('sets aside a thread whose list entry has another form, and stores all 3 of its messages once it is healed', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const head = '18c0000000000b01';
    const thread = [0, 1, 2].map((i): GmailWebMessage => {
      const id = `18c0000000000b0${i + 1}`;
      const date = new Date(time - 7 * DAY_MS + i * 3_600_000);
      return {
        id,
        threadId: head,
        labelIds: ['INBOX'],
        internalDate: date.getTime(),
        snippet: `Reply ${i + 1}`,
        raw: rawMessage({
          from: 'Dee Work <dee@example.com>',
          to: EMAIL,
          subject: 'Thread',
          text: `Reply ${i + 1}`,
          date,
          messageId: `<${id}@fixture.example>`,
        }),
      };
    });
    const s = await gmailSetup(later, { faults: { [head]: 'thread-entry' }, extra: thread });
    const kinds = (): string[] =>
      s.db
        .prepare('SELECT kind FROM source_set_aside_items WHERE account_id=? ORDER BY item_key')
        .pluck()
        .all(s.accountId) as string[];
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(kinds()).toEqual(['thread']);
      expect(codes(s)).toEqual(['gmail-message-unreadable']);
      expect(stored(s)).toBe(6);
      // Due, and still of another form: it stays in the list, and the run completes.
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(kinds()).toEqual(['thread']);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.fixture.setMessageFault(head, null);
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(codes(s)).toEqual([]);
      expect(stored(s)).toBe(9);
    } finally {
      s.close?.();
    }
  });

  // Review S5: the key of an entry with no id is a digest of its stable fields, so each read of it gives the same key.
  it('gives a list entry with no id the same key at each read, also after its labels change', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await gmailSetup(later, { extra: [recentMessage(time)], faults: { [RECENT]: 'no-id' } });
    const keys = (): string[] =>
      s.db
        .prepare('SELECT item_key FROM source_set_aside_items WHERE account_id=?')
        .pluck()
        .all(s.accountId) as string[];
    try {
      // The first run lists the message twice: in its walk, and in the overlap of its history search.
      expect(await s.run()).toEqual({ state: 'completed' });
      const first = keys();
      expect(first).toHaveLength(1);
      expect(first[0]).toMatch(/^page:/);
      // The next history search lists it again, with 1 more label.
      expect(s.fixture.changeLabels(RECENT, ['STARRED'], [])).toBe(true);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(keys()).toEqual(first);
    } finally {
      s.close?.();
    }
  });

  it('ends the run as a Gmail outage after 5 dead messages in a row, and sets none aside', async () => {
    const dead = Object.fromEntries(
      mailbox(clock.now())
        .slice(0, 5)
        .map((m) => [m.id, 'server-error' as const]),
    );
    const s = await gmailSetup(clock, { faults: dead, pageSize: 10 });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'gmail-unavailable' });
      expect(codes(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most list entries of a run have another form, and sets none aside', async () => {
    const changed = Object.fromEntries(
      mailbox(clock.now())
        .slice(0, 4)
        .map((m) => [m.id, 'list-entry' as const]),
    );
    const s = await gmailSetup(clock, { faults: changed, pageSize: 10 });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(codes(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });
});
