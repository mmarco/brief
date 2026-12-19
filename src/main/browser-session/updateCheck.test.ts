import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncOutcome,
} from '../../db/source/sourceSyncSchedule';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import type { SyncRunResult } from '../sourceSyncScheduler';
import { inBrowserCheck } from './checkRuns';
import { FakeClock } from './testing/fakes';
import {
  BROWSER_UPDATE_CHECK_INTERVAL_MS,
  BROWSER_UPDATE_CHECK_START_DELAY_MS,
  browserStopSources,
  createBrowserUpdateCheck,
  recordBrowserStopSource,
  type BrowserCheckRead,
  type BrowserUpdateCheckDeps,
} from './updateCheck';

const ada: BrowserAccountKey = { provider: 'google', accountKey: 'ada@example.com' };
const number: BrowserAccountKey = { provider: 'whatsapp', accountKey: 'whatsapp:+15550001' };

/** Lets the checks that a timer started run to their end. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
});
afterEach(() => db.close());

function connect(account: BrowserAccountKey, source: 'gmail' | 'google-calendar' | 'whatsapp'): string {
  const row = ensureSourceAccount(db, source, account.accountKey);
  setSourceEnabled(db, row.id, true);
  return row.id;
}

function completedRead(accountId: string): SyncRunResult {
  return {
    state: 'completed',
    accountOutcomes: [
      {
        accountId,
        generation: getSourceConnection(db, accountId).generation,
        state: 'completed',
        recoveryOperation: 'fixture.list',
      },
    ],
  };
}

function harness(
  read: BrowserCheckRead,
  extra: Partial<BrowserUpdateCheckDeps> = {},
  runSource: (accountId: string) => Promise<SyncRunResult> = async (id) => completedRead(id),
) {
  const clock = new FakeClock();
  const reads: BrowserAccountKey[] = [];
  const resumed: BrowserAccountKey[] = [];
  const runs: string[] = [];
  let changes = 0;
  const check = createBrowserUpdateCheck({
    db: () => db,
    clock,
    read: async (account, signal) => {
      reads.push(account);
      return read(account, signal);
    },
    runSource: async (accountId) => {
      runs.push(accountId);
      return runSource(accountId);
    },
    resumed: (account) => void resumed.push(account),
    changed: () => void changes++,
    ...extra,
  });
  return { check, clock, reads, runs, resumed, changes: () => changes };
}

/** Records the schedule block of a source account, as a stopped run or a refused run leaves it. */
function block(id: string, reason: 'unavailable' | 'reconnect-required', errorCode: string): void {
  initializeSourceSyncSchedule(db);
  recordSourceSyncOutcome(db, id, getSourceConnection(db, id).generation, { state: 'blocked', reason, errorCode });
}

const errorCodes = (): Record<string, string | null> =>
  Object.fromEntries(listSourceSyncHealth(db).map((row) => [row.account_id, row.error_code]));

describe('the check of an account that needs an update (add-browser-session-sources D7)', () => {
  it('returns the account to connected when the identity read parses, and lifts the block of its sources', async () => {
    const gmail = connect(ada, 'gmail');
    const calendar = connect(ada, 'google-calendar');
    setBrowserAccountState(db, ada, 'needs-update', 1);
    initializeSourceSyncSchedule(db);
    for (const id of [gmail, calendar])
      recordSourceSyncOutcome(db, id, getSourceConnection(db, id).generation, {
        state: 'blocked',
        reason: 'unavailable',
        errorCode: 'needs-update',
      });
    expect(listSourceSyncHealth(db).every((row) => row.blocked_reason === 'unavailable')).toBe(true);
    const h = harness(async () => 'connected');

    expect(await h.check.checkAccount(ada)).toBe('connected');

    expect(browserAccountState(db, ada)).toBe('connected');
    expect(listSourceSyncHealth(db).map((row) => [row.blocked_reason, row.error_code])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(h.resumed).toEqual([ada]);
    expect(h.changes()).toBe(1);
  });

  it('keeps needs-update and resumes nothing when the read still does not parse', async () => {
    connect(ada, 'gmail');
    setBrowserAccountState(db, ada, 'needs-update', 1);
    const h = harness(async () => 'needs-update');

    expect(await h.check.checkAccount(ada)).toBe('needs-update');

    expect(browserAccountState(db, ada)).toBe('needs-update');
    expect(h.resumed).toEqual([]);
    expect(h.changes()).toBe(0);
  });

  it('moves the account to Sign-in needed when the page shows the signed-out state', async () => {
    connect(number, 'whatsapp');
    setBrowserAccountState(db, number, 'needs-update', 1);
    const h = harness(async () => 'sign-in-needed');

    expect(await h.check.checkAccount(number)).toBe('sign-in-needed');
    expect(browserAccountState(db, number)).toBe('sign-in-needed');
    expect(h.resumed).toEqual([]);
    expect(h.changes()).toBe(1);
  });

  it('keeps needs-update when the read fails', async () => {
    connect(number, 'whatsapp');
    setBrowserAccountState(db, number, 'needs-update', 1);
    const h = harness(async () => {
      throw new Error('Chrome is not running');
    });

    expect(await h.check.checkAccount(number)).toBe('needs-update');
    expect(browserAccountState(db, number)).toBe('needs-update');
  });

  it('does not read an account that does not need an update', async () => {
    connect(ada, 'gmail');
    setBrowserAccountState(db, ada, 'connected', 1);
    const h = harness(async () => 'connected');

    expect(await h.check.checkAccount(ada)).toBe('connected');
    expect(h.reads).toEqual([]);
  });

  it('does not read a disconnected account', async () => {
    setBrowserAccountState(db, ada, 'needs-update', 1);
    const h = harness(async () => 'connected');

    expect(await h.check.checkAccount(ada)).toBe('needs-update');
    expect(h.reads).toEqual([]);
  });

  it('checks every account that needs an update after the start, then again on the slow timer', async () => {
    connect(ada, 'gmail');
    connect(number, 'whatsapp');
    setBrowserAccountState(db, ada, 'needs-update', 1);
    setBrowserAccountState(db, number, 'needs-update', 1);
    const h = harness(async () => 'needs-update');

    h.check.start();
    expect(h.reads).toEqual([]);
    h.clock.advance(BROWSER_UPDATE_CHECK_START_DELAY_MS);
    await settle();
    expect(h.reads).toEqual([ada, number]);

    h.clock.advance(BROWSER_UPDATE_CHECK_INTERVAL_MS);
    await settle();
    expect(h.reads).toEqual([ada, number, ada, number]);

    h.check.stop();
    h.clock.advance(BROWSER_UPDATE_CHECK_INTERVAL_MS);
    await settle();
    expect(h.reads).toHaveLength(4);
  });

  // Value: protects=the root cause record of the Apple needs-update flake (qa-increment-12, 3 of 6 runs);
  // fails_when=Check again stops lifting the Calendar block, or starts lifting a block of another cause; why_new=
  // 2026-12-08 investigation; seam=createBrowserUpdateCheck.checkAccount
  it('makes every Apple source due at once on Check again, also a Calendar check held back by its due time', async () => {
    const apple: BrowserAccountKey = { provider: 'apple', accountKey: 'ada@icloud.example' };
    const ids = (['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'] as const).map((source) => {
      const row = ensureSourceAccount(db, source, apple.accountKey);
      setSourceEnabled(db, row.id, true);
      return row.id;
    });
    const [mail, contacts, calendar, notes] = ids as [string, string, string, string];
    setBrowserAccountState(db, apple, 'needs-update', 1);
    initializeSourceSyncSchedule(db);
    // Calendar's own read stopped the account (blocked `unavailable`); the other 3 were refused while it was stopped.
    recordSourceSyncOutcome(db, calendar, getSourceConnection(db, calendar).generation, {
      state: 'blocked',
      reason: 'unavailable',
      errorCode: 'needs-update',
    });
    for (const id of [mail, contacts, notes])
      recordSourceSyncOutcome(db, id, getSourceConnection(db, id).generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'needs-update',
      });
    // A spec's hold of the Calendar check by its due time only (the old `holdAppleCalendarBack`).
    const tomorrow = Date.now() + 86_400_000;
    db.prepare('UPDATE source_sync_schedule SET next_eligible_at=? WHERE account_id=?').run(tomorrow, calendar);
    const h = harness(async () => 'connected');

    expect(await h.check.checkAccount(apple)).toBe('connected');

    // The check lifts the block and makes the Calendar check due now: its next read finds the same missing page and
    // moves the account back to needs-update. With no Calendar fixture page this repeats at each Check again.
    const row = (id: string) =>
      listSourceSyncHealth(db).find((r) => r.account_id === id) as {
        blocked_reason: string | null;
        next_eligible_at: number;
      };
    expect(row(calendar)).toMatchObject({ blocked_reason: null, next_eligible_at: 0 });
    for (const id of [mail, contacts, notes]) expect(row(id)).toMatchObject({ blocked_reason: null });
    expect(h.resumed).toEqual([apple]);
  });

  // Value: protects=the hold of the Calendar check that Electron specs use, which must survive Check again;
  // fails_when=Check again lifts a block whose cause it did not see go away; why_new=2026-12-08 investigation of the
  // Apple needs-update flake; seam=createBrowserUpdateCheck.checkAccount
  it('keeps a block of another cause through Check again, so a held source stays held', async () => {
    const apple: BrowserAccountKey = { provider: 'apple', accountKey: 'ada@icloud.example' };
    const mailRow = ensureSourceAccount(db, 'apple-mail', apple.accountKey);
    const calendarRow = ensureSourceAccount(db, 'apple-calendar', apple.accountKey);
    for (const row of [mailRow, calendarRow]) setSourceEnabled(db, row.id, true);
    setBrowserAccountState(db, apple, 'needs-update', 1);
    initializeSourceSyncSchedule(db);
    recordSourceSyncOutcome(db, mailRow.id, getSourceConnection(db, mailRow.id).generation, {
      state: 'blocked',
      reason: 'reconnect-required',
      errorCode: 'needs-update',
    });
    recordSourceSyncOutcome(db, calendarRow.id, getSourceConnection(db, calendarRow.id).generation, {
      state: 'blocked',
      reason: 'unavailable',
      errorCode: 'held-by-test',
    });
    const h = harness(async () => 'connected');

    expect(await h.check.checkAccount(apple)).toBe('connected');

    const blocks = Object.fromEntries(listSourceSyncHealth(db).map((r) => [r.account_id, r.error_code]));
    expect(blocks).toEqual({ [mailRow.id]: null, [calendarRow.id]: 'held-by-test' });
  });

  it('runs 1 check of an account at a time: a second request joins the first', async () => {
    connect(number, 'whatsapp');
    setBrowserAccountState(db, number, 'needs-update', 1);
    let finish: (value: 'connected') => void = () => undefined;
    const h = harness(() => new Promise((resolve) => (finish = resolve)));

    const first = h.check.checkAccount(number);
    const second = h.check.checkAccount(number);
    await Promise.resolve();
    finish('connected');
    expect(await first).toBe('connected');
    expect(await second).toBe('connected');
    expect(h.reads).toEqual([number]);
  });
});

// Value: protects=the account that flips between connected and "Brief needs an update" after a real page change
// (TODOS P2 2026-12-08); fails_when=the check resumes the account on the identity read alone while the source whose
// page changed still fails; why_new=2026-12-08 D7 recovery check; seam=createBrowserUpdateCheck.checkAccount
describe('the read of the source that stopped the account (add-browser-session-sources D7)', () => {
  /** Gmail's own read stopped ada; Calendar was refused while ada was stopped. */
  function stoppedByGmail(): { gmail: string; calendar: string } {
    const gmail = connect(ada, 'gmail');
    const calendar = connect(ada, 'google-calendar');
    setBrowserAccountState(db, ada, 'needs-update', 1);
    block(gmail, 'unavailable', 'needs-update');
    block(calendar, 'reconnect-required', 'sign-in-needed');
    return { gmail, calendar };
  }

  it('names the source whose own read stopped the account, not the sources that were refused', () => {
    const { gmail } = stoppedByGmail();
    expect(browserStopSources(db, ada)).toEqual([gmail]);
  });

  it('records the stop on the schedule row of a run that met a changed page, also outside the scheduler', () => {
    const gmail = connect(ada, 'gmail');
    const calendar = connect(ada, 'google-calendar');
    initializeSourceSyncSchedule(db);

    expect(recordBrowserStopSource(db, calendar, 'sign-in-needed')).toBe(false);
    expect(recordBrowserStopSource(db, gmail, 'needs-update')).toBe(true);

    const rows = listSourceSyncHealth(db);
    expect(rows.find((row) => row.account_id === gmail)).toMatchObject({
      blocked_reason: 'unavailable',
      error_code: 'needs-update',
    });
    expect(rows.find((row) => row.account_id === calendar)).toMatchObject({ blocked_reason: null, error_code: null });
  });

  it('runs the stopping source as a check before the account leaves needs-update, then resumes every source', async () => {
    const { gmail, calendar } = stoppedByGmail();
    const during: Array<[string | null, boolean]> = [];
    const h = harness(
      async () => 'connected',
      {},
      async (accountId) => {
        during.push([browserAccountState(db, ada), inBrowserCheck(accountId)]);
        return completedRead(accountId);
      },
    );

    expect(await h.check.checkAccount(ada)).toBe('connected');

    expect(h.runs).toEqual([gmail]);
    // The account stays stopped while the source reads, and only that source runs as a check.
    expect(during).toEqual([['needs-update', true]]);
    expect(inBrowserCheck(gmail)).toBe(false);
    expect(browserAccountState(db, ada)).toBe('connected');
    expect(errorCodes()).toEqual({ [gmail]: null, [calendar]: null });
    expect(h.resumed).toEqual([ada]);
    expect(h.changes()).toBe(1);
  });

  it('releases Calendar when the legacy Gmail stop is proven to be a reader failure', async () => {
    const { gmail, calendar } = stoppedByGmail();
    const h = harness(
      async () => 'connected',
      {},
      async () => ({
        state: 'failed',
        errorCode: 'source-needs-update',
        recoveryOperation: 'gmail.detail',
      }),
    );
    expect(await h.check.checkAccount(ada)).toBe('connected');
    expect(errorCodes()).toEqual({ [gmail]: 'source-needs-update', [calendar]: null });
    expect(h.runs).toEqual([gmail]);
    expect(h.resumed).toEqual([ada]);
  });

  it('releases a legacy stop only once both recorded causes have resolved or been reclassified', async () => {
    const { gmail, calendar } = stoppedByGmail();
    block(calendar, 'unavailable', 'needs-update');
    const both = harness(
      async () => 'connected',
      {},
      async (id) =>
        id === gmail
          ? { state: 'failed', errorCode: 'source-needs-update', recoveryOperation: 'gmail.listSourceThreads' }
          : completedRead(id),
    );
    expect(await both.check.checkAccount(ada)).toBe('connected');
    expect(new Set(both.runs)).toEqual(new Set([gmail, calendar]));
    expect(errorCodes()).toEqual({ [gmail]: 'source-needs-update', [calendar]: null });
  });

  it('resumes WhatsApp after a verified sync yields with more chats due', async () => {
    const id = connect(number, 'whatsapp');
    setBrowserAccountState(db, number, 'needs-update', 1);
    recordBrowserStopSource(db, id, 'needs-update');
    const h = harness(
      async () => 'connected',
      {},
      async () => ({
        state: 'yielded',
        accountOutcomes: [
          {
            accountId: id,
            generation: getSourceConnection(db, id).generation,
            state: 'yielded',
            recoveryOperation: 'whatsapp.sync',
          },
        ],
      }),
    );
    expect(await h.check.checkAccount(number)).toBe('connected');
    expect(h.runs).toEqual([id]);
    expect(h.resumed).toEqual([number]);
  });

  it('releases siblings after a validated mailbox page yields with more history to import', async () => {
    const { gmail, calendar } = stoppedByGmail();
    const h = harness(
      async () => 'connected',
      {},
      async () => ({
        state: 'yielded',
        accountOutcomes: [
          {
            accountId: gmail,
            generation: getSourceConnection(db, gmail).generation,
            state: 'yielded',
            recoveryOperation: 'gmail.mailboxPage',
          },
        ],
      }),
    );
    expect(await h.check.checkAccount(ada)).toBe('connected');
    expect(errorCodes()).toEqual({ [gmail]: null, [calendar]: null });
  });

  it('retains the legacy stop when the reader yields without a read', async () => {
    stoppedByGmail();
    const h = harness(
      async () => 'connected',
      {},
      async () => ({ state: 'yielded' }),
    );

    expect(await h.check.checkAccount(ada)).toBe('needs-update');
  });

  it('keeps needs-update and sends nothing when the stopping source stops again', async () => {
    const { gmail, calendar } = stoppedByGmail();
    const h = harness(
      async () => 'connected',
      {},
      async () => ({ state: 'blocked', reason: 'unavailable', errorCode: 'needs-update' }),
    );

    expect(await h.check.checkAccount(ada)).toBe('needs-update');

    expect(h.runs).toEqual([gmail]);
    expect(browserAccountState(db, ada)).toBe('needs-update');
    expect(errorCodes()).toEqual({ [gmail]: 'needs-update', [calendar]: 'sign-in-needed' });
    expect(h.resumed).toEqual([]);
    expect(h.changes()).toBe(0);
  });

  it('keeps needs-update when the run fails, throws, or reports a failed outcome for the source', async () => {
    const { gmail } = stoppedByGmail();
    const results: Array<() => Promise<SyncRunResult>> = [
      async () => ({ state: 'failed', errorCode: 'source-check-failed' }),
      async () => {
        throw new Error('needs-update');
      },
      async () => ({
        state: 'completed',
        accountOutcomes: [{ accountId: gmail, generation: 1, state: 'failed', errorCode: 'needs-update' }],
      }),
      async () => ({ state: 'deferred', notBefore: 5 }),
    ];
    for (const result of results) {
      const h = harness(async () => 'connected', {}, result);
      expect(await h.check.checkAccount(ada)).toBe('needs-update');
      expect(browserAccountState(db, ada)).toBe('needs-update');
      expect(h.changes()).toBe(0);
    }
  });

  it('runs no source when the identity read does not pass', async () => {
    stoppedByGmail();
    const h = harness(async () => 'needs-update');

    expect(await h.check.checkAccount(ada)).toBe('needs-update');
    expect(h.runs).toEqual([]);
  });

  it('keeps the identity read as the only test when no source recorded the stop', async () => {
    const calendar = connect(ada, 'google-calendar');
    setBrowserAccountState(db, ada, 'needs-update', 1);
    block(calendar, 'reconnect-required', 'sign-in-needed');
    const h = harness(async () => 'connected');

    expect(await h.check.checkAccount(ada)).toBe('connected');
    expect(h.runs).toEqual([]);
    expect(h.resumed).toEqual([ada]);
  });

  it('changes nothing when the account was disconnected or reconnected while the source read', async () => {
    stoppedByGmail();
    const h = harness(
      async () => 'connected',
      {},
      async () => {
        setBrowserAccountState(db, ada, 'sign-in-needed', 2);
        return { state: 'completed' };
      },
    );

    expect(await h.check.checkAccount(ada)).toBe('needs-update');
    expect(browserAccountState(db, ada)).toBe('sign-in-needed');
    expect(h.resumed).toEqual([]);
  });
});
