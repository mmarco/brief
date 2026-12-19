/**
 * Apple Mail in the item resilience suite (make-source-imports-resilient 11.2, D13). The real driver
 * (`runAppleMailSource`), the real connector and the browser client read the fixture iCloud Mail app in a test
 * Chromium, and the real ingestion commits to a database in memory.
 *
 * The account has 4 messages in INBOX and 2 in Archive, each in its own thread. The item faults touch the second
 * message of INBOX. The container fault refuses the list of Archive.
 */
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateIcloudMailAccount, mailControlGeneration } from '../../db/apple/appleMailAccounts';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
import { createIcloudSessionFixture } from '../../shared/node/browser-session/testing/icloudFixture';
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
import { runAppleMailSource } from '../../main/appleMailSourceDriver';
import { createIcloudMailBrowserClient } from './browser/client';
import { createMailWebFixture, type MailMessageFault, type MailWebFixture } from './browser/__fixtures__/mailWeb';

const ME = 'ada@icloud.example';
const DAY_MS = 86_400_000;
const DAYS = 30;
/** The message that the item faults touch. */
const FAULTY = { folder: 'INBOX', uid: 2 };
/** The folder that the container fault touches. It holds 2 messages. */
const FAULTY_FOLDER = 'Archive';
/** Every message of the account. */
const HELD = 6;

const browser = useBrowserFixture();

/** 4 messages in INBOX and 2 in Archive, 1 to 6 days before `now`, each in its own thread. */
function mailbox(fixture: MailWebFixture, now: number): void {
  for (let i = 0; i < HELD; i++)
    fixture.add({
      folder: i < 4 ? 'INBOX' : FAULTY_FOLDER,
      subject: `Note ${i + 1}`,
      from: 'Dee Work <dee@example.com>',
      to: [ME],
      receivedAt: now - (i + 1) * DAY_MS,
      text: `Note ${i + 1}`,
      seen: true,
    });
}

/**
 * 1 iCloud Mail account on the fixture pages. `prepare` gives the fixture its faults. Each run of the setup is 1 run
 * of the driver at the clock's time.
 */
async function appleMailSetup(
  clock: ResilienceClock,
  prepare: (fixture: MailWebFixture) => void = () => {},
): Promise<ResilienceSetup & { fixture: MailWebFixture }> {
  const fixture = createMailWebFixture();
  mailbox(fixture, clock.now());
  prepare(fixture);
  const session = createIcloudSessionFixture({ account: () => ME });
  browser.serve(async (request) => (await session.route(request)) ?? fixture.route(request));
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateIcloudMailAccount(db, ME, clock.now() - DAYS * DAY_MS);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'apple-mail' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runAppleMailSource(db, {
            client: createIcloudMailBrowserClient(page, {
              origins: browser.origins('apple'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: ME,
            }),
            activate: false,
            controlGeneration: mailControlGeneration(db),
            days: DAYS,
            workDomains: [],
            filesRoot: join(tmpdir(), 'brief-apple-mail-resilience-no-files'),
            step: 'metadata',
            signal,
            now: clock.now,
          }),
        browserAccount,
      ),
    heal: () => fixture.heal(),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // The item faults lose 1 of 6 messages.
    expected: { stored: HELD - 1, kind: 'message', containerKind: 'folder' },
  };
}

/** The fixture fault of each item fault of the suite. */
const FAULTS: Record<Exclude<ResilienceFault, 'bad-page' | 'dead-container'>, MailMessageFault> = {
  'bad-item': 'no-subject',
  'dead-item': 'thread-refused',
  'item-returns': 'thread-refused',
};

sourceItemResilienceSuite({
  source: 'apple-mail',
  containers: true,
  optional: {
    // The message's thread read is refused for ever: the due read of the message sets it aside again.
    'item-still-fails': {
      setup: (clock) => appleMailSetup(clock, (f) => f.setMessageFault(FAULTY.folder, FAULTY.uid, 'thread-refused')),
    },
    'held-refresh-fails': {
      none: 'a held message is never read again: a change of its flags stores the held message with its new flags',
    },
  },
  async setup(fault, clock) {
    if (fault === 'bad-page') {
      // The first list answer has another form: nothing is stored.
      const s = await appleMailSetup(clock, (f) => f.breakList());
      return { ...s, expected: { ...s.expected, stored: 0 } };
    }
    if (fault === 'dead-container') {
      const s = await appleMailSetup(clock, (f) => f.refuseFolder(FAULTY_FOLDER));
      return { ...s, expected: { ...s.expected, stored: HELD - 2 } };
    }
    return appleMailSetup(clock, (f) => f.setMessageFault(FAULTY.folder, FAULTY.uid, FAULTS[fault]));
  },
});

describe('Apple Mail item faults (make-source-imports-resilient 11.2, 11.3)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };
  const rows = (s: ResilienceSetup) =>
    s.db
      .prepare('SELECT kind,item_key key,reason_code code FROM source_set_aside_items WHERE account_id=? ORDER BY 2')
      .all(s.accountId) as Array<{ kind: string; key: string; code: string }>;
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;
  const phase = (s: ResilienceSetup): unknown =>
    s.db.prepare('SELECT phase FROM apple_mail_cutover_state WHERE account_id=?').pluck().get(s.accountId);
  /** The native key of the faulty message: its folder, UID validity and UID. The fixture's INBOX has UID validity 1000. */
  const FAULTY_KEY = `${FAULTY.folder}:1000:${FAULTY.uid}`;
  /** Adds `n` messages to INBOX, newer than the others, each with the fault. */
  const newer = (f: MailWebFixture, n: number, fault: MailMessageFault): void => {
    for (let i = 0; i < n; i++) {
      const m = f.add({
        folder: 'INBOX',
        subject: `Newer ${i + 1}`,
        from: 'dee@example.com',
        to: [ME],
        receivedAt: clock.now() - (i + 1) * 60_000,
        text: 'newer',
        seen: true,
      });
      f.setMessageFault(m.folder, m.uid, fault);
    }
  };

  it.each([
    ['a thread read that answers 404', 'thread-refused', 'apple-mail-message-unreadable'],
    ['a thread entry with no subject', 'no-subject', 'apple-mail-message-unreadable'],
    ['a thread entry with a file name over the limit', 'long-file-name', 'apple-mail-message-unreadable'],
    ['a thread read that answers 500 for ever', 'thread-server-error', 'apple-mail-message-unavailable'],
  ] as const)('sets aside 1 message for %s and stores the others', async (_name, fault, code) => {
    const s = await appleMailSetup(clock, (f) => f.setMessageFault(FAULTY.folder, FAULTY.uid, fault));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([{ kind: 'message', key: FAULTY_KEY, code }]);
      expect(stored(s)).toBe(HELD - 1);
      expect(phase(s)).toBe('complete');
    } finally {
      s.close?.();
    }
  });

  it('sets aside a folder whose list iCloud refuses, and reads the other folders', async () => {
    const s = await appleMailSetup(clock, (f) => f.refuseFolder(FAULTY_FOLDER));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([{ kind: 'folder', key: FAULTY_FOLDER, code: 'apple-mail-folder-refused' }]);
      expect(stored(s)).toBe(HELD - 2);
    } finally {
      s.close?.();
    }
  });

  it('reads a due folder again by its list, and stores its messages once iCloud gives it', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await appleMailSetup(later, (f) => f.refuseFolder(FAULTY_FOLDER));
    try {
      await s.run();
      // Due, but still refused: it stays in the list.
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s).map((r) => r.kind)).toEqual(['folder']);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(HELD);
    } finally {
      s.close?.();
    }
  });

  it('reads a due message again by id, and stores it once iCloud gives it', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await appleMailSetup(later, (f) => f.setMessageFault(FAULTY.folder, FAULTY.uid, 'no-subject'));
    try {
      await s.run();
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s).map((r) => r.code)).toEqual(['apple-mail-message-unreadable']);
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      s.heal?.();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(HELD);
    } finally {
      s.close?.();
    }
  });

  it('ends the run as an iCloud outage after 5 dead messages in a row, and sets none aside', async () => {
    const s = await appleMailSetup(clock, (f) => newer(f, 5, 'thread-server-error'));
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'icloud-unavailable' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most messages of a run have another form, and sets none aside', async () => {
    // 4 of the 8 messages of the INBOX page have another form.
    const s = await appleMailSetup(clock, (f) => newer(f, 4, 'no-subject'));
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(rows(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });
});
