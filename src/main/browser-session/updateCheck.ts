/**
 * The check of an account that shows "Brief needs an update" (add-browser-session-sources D7). A changed web app
 * stops that account's reads and writes. The account must not stay stopped when the page parses again (a provider
 * that changed back, a Brief update, or a page that failed once), so Brief checks it again by itself:
 *
 * - at the start of Brief, after a short delay (this includes the first start after a Brief update);
 * - on a slow timer, every `BROWSER_UPDATE_CHECK_INTERVAL_MS`;
 * - when the user selects Check again on the account's row in Settings.
 *
 * The check has 2 steps. Both read only, and write nothing at the provider.
 *
 * 1. The identity read of the provider's app page (`readSignedInIdentity`), in the account's own page under its lease.
 *    - The page shows the provider's signed-out state: the account moves to `sign-in-needed`, which offers Reconnect.
 *    - Any other result than the account's identity (a changed page, another identity, no Chrome, an error) keeps
 *      `needs-update`.
 * 2. The read of each source whose own read stopped the account (`browserStopSources`): its schedule row is blocked
 *    `unavailable` with the code `needs-update`. The sources that were only refused while the account was stopped are
 *    blocked `reconnect-required`. The check runs the ordinary scheduled run of each stopping source, as its check run
 *    (`checkRuns.ts`): the account stays `needs-update`, only that source runs, and its lease has the purpose `check`.
 *    The run stores what an ordinary run stores and refuses a changed page as an ordinary run does.
 *    - Every run passes: the account returns to `connected`, the blocks of its sources are lifted, and its sources run
 *      again from their committed checkpoints.
 *    - A source-only incompatibility becomes a warning on that reader. Other inconclusive failures keep the account stopped.
 *    - No source recorded the stop (the stop came from a read outside a source run): the identity read is the test.
 *
 * One check of an account runs at a time; a second request joins it. A healthy account is never checked.
 */
import { GMAIL_MAILBOX_PAGE, WHATSAPP_SYNC } from '../../shared/node/sourceReadTrace';
import type { Page } from 'playwright-core';
import type { Db } from '../../db/index';
import {
  browserAccount,
  browserAccounts,
  browserAccountState,
  setBrowserAccountState,
} from '../../db/browser/browserAccounts';
import {
  enabledSourceAccountIdsWithKey,
  enabledSourceAccountWithKey,
  getSourceConnection,
} from '../../db/source/sourceAccounts';
import {
  clearSourceSyncBlock,
  clearSourceSyncWarningIfUnchanged,
  type SourceSyncHealth,
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncOutcome,
  recordSourceNeedsUpdate,
} from '../../db/source/sourceSyncSchedule';
import type { BrowserAccountKey, BrowserCheckOutcome } from '../../shared/web/browserSession';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import type { SyncErrorCategory } from '../sourceSyncErrors';
import type { SyncRunResult } from '../sourceSyncScheduler';
import { runAsBrowserCheck } from './checkRuns';
import type { Clock } from './clock';
import { providerSources } from './disconnect';
import { readSignedInIdentity } from './identity';
import { readSignedInIdentities } from './signedInIdentities';

/** The first check after the start waits this long, so boot work goes first. */
export const BROWSER_UPDATE_CHECK_START_DELAY_MS = 30_000;
/** The slow timer of the check. */
export const BROWSER_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type { BrowserCheckOutcome } from '../../shared/web/browserSession';

/** The read of one account. Throws for a read that could not run, which keeps the account's state. */
export type BrowserCheckRead = (account: BrowserAccountKey, signal: AbortSignal) => Promise<BrowserCheckOutcome>;

export interface BrowserUpdateCheckDeps {
  db(): Db | undefined;
  clock: Clock;
  read: BrowserCheckRead;
  /**
   * The ordinary scheduled run of the source account `accountId` (its source module's `runScheduled`). The check
   * calls it inside the source's check run, while the account stays `needs-update`. A throw counts as a failed run.
   */
  runSource(accountId: string): Promise<SyncRunResult>;
  /** The account is connected again: its sources run from their committed checkpoints. */
  resumed?(account: BrowserAccountKey): void;
  /** An account changed state: Settings and the Inbox Sources popover read the states again. */
  changed?(): void;
  startDelayMs?: number;
  intervalMs?: number;
}

export interface BrowserUpdateCheck {
  /** Checks `account` if it shows "Brief needs an update", and returns its state after the check. */
  checkAccount(account: BrowserAccountKey): Promise<BrowserCheckOutcome>;
  /** Checks every account that shows "Brief needs an update", one after the other. */
  checkAll(): Promise<void>;
  /** The first check after the start delay, then the slow timer. */
  start(): void;
  /** Stops the timer and ends a check in progress. */
  stop(): void;
}

/** Lifts the blocks that the stop left on every enabled source of the account. */
function liftBlocks(db: Db, account: BrowserAccountKey, previous: SourceSyncHealth[]): void {
  const ids = new Set(enabledSourceAccountIdsWithKey(db, providerSources(account.provider), account.accountKey));
  for (const row of previous) {
    if (!ids.has(row.account_id)) continue;
    if (row.error_code === 'needs-update') clearSourceSyncBlock(db, row.account_id, 'needs-update');
    else if (row.error_code === 'sign-in-needed') clearSourceSyncWarningIfUnchanged(db, row);
  }
}

/**
 * The source accounts of `account` whose own read stopped it: enabled rows blocked `unavailable` with the code
 * `needs-update`, as a run that met a changed page leaves them (`syncRunFailure`, `recordBrowserStopSource`). A source
 * that was only refused while the account was stopped is blocked `reconnect-required`, and is not one of them.
 */
export function browserStopSources(db: Db, account: BrowserAccountKey): string[] {
  const ids = new Set(enabledSourceAccountIdsWithKey(db, providerSources(account.provider), account.accountKey));
  return listSourceSyncHealth(db)
    .filter(
      (row) => ids.has(row.account_id) && row.blocked_reason === 'unavailable' && row.error_code === 'needs-update',
    )
    .map((row) => row.account_id);
}

/**
 * A run of the source account `accountId` failed with `category`. A changed web app records the stop on the source's
 * schedule row, as a scheduled run's result does, also for a run outside the scheduler (a Connect, a boot resume).
 * Returns true when the row recorded it.
 */
export function recordBrowserStopSource(db: Db, accountId: string, category: SyncErrorCategory): boolean {
  if (category !== 'needs-update') return false;
  initializeSourceSyncSchedule(db);
  return recordSourceSyncOutcome(db, accountId, getSourceConnection(db, accountId).generation, {
    state: 'blocked',
    reason: 'unavailable',
    errorCode: 'needs-update',
  });
}

/** True when the check run of `accountId` read its pages: it completed or yielded, and no outcome of it failed. */
function sourceCheckPassed(accountId: string, generation: number, result: SyncRunResult): boolean {
  if (result.state !== 'completed' && result.state !== 'yielded') return false;
  if (!result.accountOutcomes) return false;
  return result.accountOutcomes.some(
    (outcome) =>
      outcome.accountId === accountId &&
      outcome.generation === generation &&
      ((outcome.state === 'completed' && !!outcome.recoveryOperation) ||
        (outcome.state === 'yielded' &&
          (outcome.recoveryOperation === GMAIL_MAILBOX_PAGE || outcome.recoveryOperation === WHATSAPP_SYNC))),
  );
}

const keyOf = (account: BrowserAccountKey): string => `${account.provider}\u0000${account.accountKey}`;

export function createBrowserUpdateCheck(deps: BrowserUpdateCheckDeps): BrowserUpdateCheck {
  const running = new Map<string, Promise<BrowserCheckOutcome>>();
  let timer: unknown = null;
  let stopped = true;
  let abort = new AbortController();

  const needsCheck = (db: Db, account: BrowserAccountKey): boolean =>
    browserAccountState(db, account) === 'needs-update' &&
    enabledSourceAccountWithKey(db, providerSources(account.provider), account.accountKey);

  /** A reconnect or a changed source binding invalidates the whole identity check. */
  function binding(db: Db, account: BrowserAccountKey): string | null {
    const row = browserAccount(db, account);
    if (row?.state !== 'needs-update') return null;
    const ids = enabledSourceAccountIdsWithKey(db, providerSources(account.provider), account.accountKey);
    return JSON.stringify([row.updatedAt, ...ids.map((id) => [id, getSourceConnection(db, id).generation])]);
  }

  async function run(account: BrowserAccountKey): Promise<BrowserCheckOutcome> {
    const db = deps.db();
    if (!db) return 'needs-update';
    const previous = listSourceSyncHealth(db);
    const signal = abort.signal;
    const original = binding(db, account);
    const current = () => original !== null && !signal.aborted && deps.db() === db && binding(db, account) === original;
    let outcome: BrowserCheckOutcome;
    try {
      outcome = await deps.read(account, signal);
    } catch {
      return 'needs-update';
    }
    if (!current() || outcome === 'needs-update') return 'needs-update';
    if (outcome === 'connected') {
      const sources = browserStopSources(db, account);
      for (const accountId of sources) {
        const generation = getSourceConnection(db, accountId).generation;
        let result: SyncRunResult;
        try {
          result = await runAsBrowserCheck(accountId, account, () => deps.runSource(accountId));
        } catch {
          return 'needs-update';
        }
        if (!current()) return 'needs-update';
        const own =
          'accountOutcomes' in result &&
          result.accountOutcomes?.find(
            (r) => r.accountId === accountId && r.generation === generation && r.state === 'failed',
          );
        const failed = own || (result.state === 'failed' || result.state === 'blocked' ? result : null);
        const operation = failed && 'recoveryOperation' in failed ? failed.recoveryOperation : undefined;
        const recoveryOperation =
          operation ??
          (result.state === 'failed' && result.errorCode === failed?.errorCode ? result.recoveryOperation : undefined);
        if (failed?.errorCode === 'source-needs-update' && recoveryOperation) {
          const now = deps.clock.now();
          if (
            !recordSourceNeedsUpdate(
              db,
              accountId,
              generation,
              recoveryOperation,
              now,
              now + BROWSER_UPDATE_CHECK_INTERVAL_MS,
            )
          )
            return 'needs-update';
        } else if (!sourceCheckPassed(accountId, generation, result)) return 'needs-update';
      }
      // A sibling can acquire a new shared stop while the recovery read is pending.
      if (browserStopSources(db, account).some((id) => !sources.includes(id))) return 'needs-update';
    }
    setBrowserAccountState(db, account, outcome, deps.clock.now());
    if (outcome === 'connected') liftBlocks(db, account, previous);
    deps.changed?.();
    if (outcome === 'connected') deps.resumed?.(account);
    return outcome;
  }

  function checkAccount(account: BrowserAccountKey): Promise<BrowserCheckOutcome> {
    const db = deps.db();
    if (!db) return Promise.resolve('needs-update');
    if (!needsCheck(db, account)) {
      const state = browserAccountState(db, account);
      return Promise.resolve(state === 'connected' || state === 'sign-in-needed' ? state : 'needs-update');
    }
    const key = keyOf(account);
    const joined = running.get(key);
    if (joined) return joined;
    const check = run(account).finally(() => running.delete(key));
    running.set(key, check);
    return check;
  }

  async function checkAll(): Promise<void> {
    const db = deps.db();
    if (!db) return;
    for (const row of browserAccounts(db)) {
      if (abort.signal.aborted) return;
      if (row.state === 'needs-update') await checkAccount(row.account);
    }
  }

  function schedule(ms: number): void {
    timer = deps.clock.setTimeout(() => {
      timer = null;
      if (stopped) return;
      void checkAll().finally(() => {
        if (!stopped) schedule(deps.intervalMs ?? BROWSER_UPDATE_CHECK_INTERVAL_MS);
      });
    }, ms);
  }

  return {
    checkAccount,
    checkAll,
    start() {
      if (!stopped) return;
      stopped = false;
      abort = new AbortController();
      schedule(deps.startDelayMs ?? BROWSER_UPDATE_CHECK_START_DELAY_MS);
    },
    stop() {
      stopped = true;
      if (timer !== null) deps.clock.clearTimeout(timer);
      timer = null;
      abort.abort();
    },
  };
}

/** What the read of a check uses of the browser session. `BrowserSession` satisfies it. */
export interface BrowserCheckSession {
  withAccountPage<T>(
    account: BrowserAccountKey,
    run: (page: Page) => Promise<T>,
    signal: AbortSignal,
    o?: { purpose?: 'check' },
  ): Promise<T>;
  origins(provider: BrowserAccountKey['provider']): ProviderOriginSet;
}

/**
 * The read of a check: the identity read of the provider's app page, in the account's page under its lease. Google
 * and Slack hold several accounts in 1 profile, so their signed-in identities are read in full.
 */
export function identityCheckRead(session: () => Promise<BrowserCheckSession>, timeoutMs?: number): BrowserCheckRead {
  return async (account, signal) => {
    const open = await session();
    const origins = open.origins(account.provider);
    const options = timeoutMs !== undefined ? { timeoutMs } : {};
    return open.withAccountPage(
      account,
      async (page) => {
        const first = await readSignedInIdentity(page, account.provider, origins, options);
        if (first.kind === 'signed-out') return 'sign-in-needed';
        if (first.kind !== 'signed-in') return 'needs-update';
        const all =
          account.provider === 'google' || account.provider === 'slack'
            ? await readSignedInIdentities(page, account.provider, origins, options)
            : [first.identity];
        return all.some((identity) => identity.accountKey === account.accountKey) ? 'connected' : 'needs-update';
      },
      signal,
      { purpose: 'check' },
    );
  };
}
