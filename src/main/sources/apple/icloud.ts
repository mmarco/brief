/**
 * The 4 Apple sources in main (add-browser-session-sources D3, D12, tasks 10.3, 11.5 and 17.10): each reads iCloud in
 * the one Brief-owned Chrome. The earlier local readers of this Mac are removed (task 17.10).
 *
 * One Apple connection: Connect of any Apple source signs in the 1 Apple Account in the visible window (D3), unless its
 * session is already connected, and then connects every Apple source on the browser path, each with 1 source account
 * whose key is the Apple Account's address. A second Apple Account is refused before a window opens (D2,
 * `accountLimit`). Disconnect of an Apple source is a Disconnect of the group (`BROWSER_APPLE_SOURCES`): the 4 sources stop
 * together, and the Apple session is released with its site data (D11). Nothing is signed out at Apple.
 *
 * An import of a source starts only after the removal of its earlier local data completes (`appleImportAllowed`, D9
 * step 5). The account's browser state says whether a run can start: only a `connected` session runs.
 *
 * A row keeps no failure note in memory (make-source-imports-resilient 15.1, D10). It reads the failure that the last
 * run recorded on the schedule row, while no page was committed after it, with the text of the 1 catalog (D11).
 */
import { join } from 'node:path';
import { app } from 'electron';
import type { Db } from '../../../db/index.js';
import { browserAccounts } from '../../../db/browser/browserAccounts.js';
import { activateIcloudMailAccount, mailControlGeneration } from '../../../db/apple/appleMailAccounts.js';
import {
  appleNotesControlGeneration,
  bindAppleNotesStore,
  selectIcloudNotesAccount,
} from '../../../db/apple/appleNotes.js';
import { activateIcloudCalendarAccount } from '../../../db/apple/appleCalendarAccounts.js';
import { pendingAppleMailFile } from '../../../db/apple/appleMailFiles.js';
import { settleAppleContactsDeletion } from '../../../db/apple/appleContactsLifecycle.js';
import { activateAccount } from '../../../db/source/sourceRepositoryHelpers.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { accountRowFailure } from '../../../db/source/sourceSyncStatus.js';
import {
  enabledSourceAccountIdsWithKey,
  getSourceAccount,
  getSourceConnection,
  setSourceEnabled,
  sourceAccountIds,
} from '../../../db/source/sourceAccounts.js';
import { readAppleMailConfig, writeAppleMailConfig } from '../../../connectors/apple-mail/config.js';
import {
  BROWSER_APPLE_SOURCES,
  type BrowserAccountState,
  type BrowserAppleSource,
} from '../../../shared/web/browserSession.js';
import { sourceFailureText } from '../../../shared/web/sourceFailureCopy.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { BrowserSessionSpec, BackfillSpec } from '../../workers/backfill-protocol.js';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../browser-session/signIn.js';
import { appleImportAllowed } from '../../browser-session/appleUpgrade.js';
import { icloudNotesBinding } from '../../appleNotesSourceDriver.js';
import { connectorStateDir, phoneRegion, workDomainsFromEnv } from '../../env.js';
import { cleanupAppleMailAccountFiles, cleanupAppleMailFiles } from '../../storage/appleMailFileStore.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { runScheduledCheck, settleBounded, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import { drainFiles } from '../drainFiles.js';
import { scheduledBrowserRunAllowed } from '../../browser-session/checkRuns.js';

export type AppleSource = BrowserAppleSource;

/** What the Apple sources use of main's browser session. */
export interface AppleBrowserPort {
  /** Connect or Reconnect the Apple Account in the visible window (D3). */
  signIn(request: BrowserSignInRequest): Promise<BrowserSignInResult>;
  /** The browser part of a run spec for the account. Rejects with `ChromeUnavailableError` while Chrome is missing. */
  spec(accountKey: string): Promise<BrowserSessionSpec>;
  /** The account's browser state, or null for an account with no browser session. */
  state(accountKey: string): BrowserAccountState | null;
}

/** What the Apple sources use of the backfill worker. */
export interface AppleWorkerPort {
  /** Project Contacts again after an Apple Contacts deletion (the Contact projection). */
  projectContacts(region: string): Promise<{ status: string }>;
}

/** Connect while the Apple sign-in slot is held: no sign-in starts, so no progress reports it. */
export const APPLE_SIGN_IN_BUSY = 'A sign-in is already in progress. Finish or close it first.';

const SIGN_IN_SLOT = 'apple:icloud:sign-in';
const runSlot = (kind: AppleSource, accountId: string): string => `${kind}:icloud:${accountId}`;
const filesSlot = (accountId: string): string => `apple-mail:icloud-files:${accountId}`;
const DAY = 86_400_000;

/** The Apple Account that Brief holds a browser session for, or null. */
export function heldAppleAccount(db: Db): string | null {
  return browserAccounts(db, 'apple')[0]?.account.accountKey ?? null;
}

/**
 * Enable the source account of `kind` for the Apple Account `address`, as the 1 Apple connection does. Notes binds its
 * iCloud store; Mail sets its window's lower bound.
 */
export function activateIcloudSource(db: Db, kind: AppleSource, address: string, now: number): string {
  switch (kind) {
    case 'apple-mail': {
      const days = readAppleMailConfig(connectorStateDir()).backfillDays;
      return activateIcloudMailAccount(db, address, now - days * DAY).id;
    }
    case 'apple-notes': {
      const store = bindAppleNotesStore(db, icloudNotesBinding(address), true);
      const [account] = selectIcloudNotesAccount(db, store, address, true);
      if (!account) throw new Error('note-account-unavailable');
      return account.id;
    }
    case 'apple-calendar':
      return activateIcloudCalendarAccount(db, address).id;
    case 'apple-contacts':
      return activateAccount(db, 'apple-contacts', address, address, 'contacts-cleanup-pending').account.id;
  }
}

export interface IcloudSources {
  /** The iCloud module of `kind`. */
  module(kind: AppleSource): SourceModule;
  /** Re-queue the iCloud Mail file pass of an account (Content's Retry). */
  retryFiles(accountId: string): void;
}

export function createIcloudSources(
  ctx: SourceContext,
  port: AppleBrowserPort,
  worker: AppleWorkerPort,
): IcloudSources {
  const db = (): Db => {
    if (!ctx.db) throw new Error('DB not open');
    return ctx.db;
  };
  const filesRoot = (): string => join(app.getPath('userData'), 'source-files', 'apple-mail');

  const accountsOf = (kind: AppleSource): string[] =>
    ctx.db ? sourceAccountIds(ctx.db, kind).filter((id) => getSourceConnection(ctx.db!, id).enabled) : [];
  const settle = (kind: AppleSource, message?: string): ConnectorState =>
    ctx.setStatus(kind, accountsOf(kind).length > 0 ? 'connected' : 'not-connected', message);

  /** The run spec of `kind` for the account `accountId`. */
  async function spec(
    kind: AppleSource,
    accountId: string,
    o: { activate?: boolean; step?: 'metadata' | 'files' } = {},
  ): Promise<BackfillSpec> {
    const d = db();
    const account = getSourceAccount(d, accountId);
    const browser = await port.spec(account.account_key);
    const generation = getSourceConnection(d, accountId).generation;
    switch (kind) {
      case 'apple-mail':
        return {
          kind,
          backfillDays: readAppleMailConfig(connectorStateDir()).backfillDays,
          workDomains: workDomainsFromEnv(),
          sourceModel: {
            activate: o.activate ?? false,
            controlGeneration: mailControlGeneration(d),
            step: o.step ?? 'metadata',
            ...(o.step === 'files' ? { maxFileJobs: 1 } : {}),
          },
          browser,
        };
      case 'apple-notes':
        return {
          kind,
          sourceModel: { activate: o.activate ?? false, controlGeneration: appleNotesControlGeneration(d) },
          browser,
        };
      case 'apple-contacts':
        return { kind, sourceModel: { accountId, generation }, browser };
      case 'apple-calendar':
        return {
          kind,
          sourceAccount: { id: accountId, key: account.account_key, label: account.label, generation },
          workDomains: workDomainsFromEnv(),
          selfEmail: account.account_key,
          browser,
        };
    }
  }

  /** The session can run: its browser state is `connected`, and the removal of the earlier local data is complete. */
  const runnable = (kind: AppleSource, accountId: string): boolean => {
    const d = db();
    return port.state(getSourceAccount(d, accountId).account_key) === 'connected' && appleImportAllowed(d, kind);
  };

  function startFiles(accountId: string): void {
    void drainFiles(ctx, {
      key: filesSlot(accountId),
      label: 'apple-mail',
      tolerateFailures: true,
      settleQuietly: true,
      remaining: () => (ctx.db ? (pendingAppleMailFile(ctx.db, accountId)?.id ?? '') : ''),
      ready: () =>
        !!ctx.db && getSourceConnection(ctx.db, accountId).enabled === 1 && runnable('apple-mail', accountId),
      batch: async (signal) => {
        await ctx.backfill(await spec('apple-mail', accountId, { step: 'files' }), signal, 'boot');
      },
    });
  }

  /** The explicit import of 1 source: Mail drains held files while its metadata walk runs. */
  function startImport(kind: AppleSource, accountId: string, activate: boolean): void {
    const key = runSlot(kind, accountId);
    if (ctx.runs.running(key) || ctx.runs.controller(key)) return;
    const abort = new AbortController();
    ctx.runs.hold(key, abort);
    const run = (async (): Promise<void> => {
      try {
        if (kind === 'apple-mail' && runnable(kind, accountId)) startFiles(accountId);
        let first = activate;
        for (let turn = 0; turn < 200 && !abort.signal.aborted; turn++) {
          if (!runnable(kind, accountId)) return;
          const result = await ctx.backfill(await spec(kind, accountId, { activate: first }), abort.signal, 'boot');
          first = false;
          if (kind === 'apple-mail' && !abort.signal.aborted) startFiles(accountId);
          // A failed run is over: the row reads its outcome from the sync status (D10).
          if (result.accountOutcomes?.some((o) => o.state === 'failed')) return;
          if (!result.yielded) break;
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn(`[${kind}] iCloud import paused:`, describeSyncError(error));
      } finally {
        ctx.runs.drop(key, abort);
        settle(kind);
      }
    })();
    void ctx.runs.track(key, run);
  }

  /**
   * Connect: the Apple Account's session (a sign-in when none is connected), then every Apple source on the browser path
   * whose earlier local data is removed.
   */
  async function connect(kind: AppleSource, options: Parameters<SourceModule['connect']>[0]): Promise<ConnectorState> {
    if (ctx.runs.controller(SIGN_IN_SLOT)) return settle(kind, APPLE_SIGN_IN_BUSY);
    const abort = new AbortController();
    ctx.runs.hold(SIGN_IN_SLOT, abort);
    try {
      if (kind === 'apple-mail' && options?.backfillDays !== undefined)
        writeAppleMailConfig(connectorStateDir(), { backfillDays: options.backfillDays });
      const held = heldAppleAccount(db());
      let address = held && port.state(held) === 'connected' ? held : null;
      if (!address) {
        // A session that the user chose after `several-signed-in` binds with no window (D3). A held account uses
        // Reconnect.
        const chosen = !held && options?.chooseSignedIn && options.accountKey ? options.accountKey : null;
        const result = await port
          .signIn(
            held
              ? {
                  provider: 'apple',
                  mode: 'reconnect',
                  expected: { provider: 'apple', accountKey: held },
                  signal: abort.signal,
                }
              : chosen
                ? {
                    provider: 'apple',
                    mode: 'choose',
                    expected: { provider: 'apple', accountKey: chosen },
                    signal: abort.signal,
                  }
                : { provider: 'apple', mode: 'connect', signal: abort.signal },
          )
          .catch((error: unknown) => {
            // The sign-in progress holds the outcome `failed`.
            console.warn(`[${kind}] Apple sign-in failed:`, describeSyncError(error));
            return null;
          });
        // A result that binds no account writes no sentence: the connect block states its outcome from the sign-in
        // progress (clarify-source-connection-settings D2).
        if (!result) return settle(kind);
        if (result.kind !== 'signed-in' || abort.signal.aborted || !(options?.isCurrent?.() ?? true))
          return settle(kind);
        address = result.identity.accountKey;
      }
      const now = Date.now();
      for (const source of BROWSER_APPLE_SOURCES) {
        if (!appleImportAllowed(db(), source)) continue;
        // Another source of the group connects only when it was not disconnected on purpose: Connect of any 1 is the
        // connection of the Apple Account (D12).
        const accountId = activateIcloudSource(db(), source, address, now);
        startImport(source, accountId, true);
        if (source !== kind) settle(source);
      }
      return settle(kind);
    } catch (error) {
      console.warn(`[${kind}] Apple sign-in failed:`, describeSyncError(error));
      return settle(kind, 'Apple sign-in failed. Try again.');
    } finally {
      ctx.runs.drop(SIGN_IN_SLOT, abort);
      ctx.statusChanged?.();
    }
  }

  function moduleOf(kind: AppleSource): SourceModule {
    return {
      kind,
      boot: 'planned',
      connect: (options) => connect(kind, options),
      cancel() {
        ctx.runs.abort(SIGN_IN_SLOT);
        for (const id of accountsOf(kind)) {
          ctx.runs.abort(runSlot(kind, id));
          if (kind === 'apple-mail') ctx.runs.abort(filesSlot(id));
          if (ctx.db) setSourceEnabled(ctx.db, id, false);
        }
        return settle(kind);
      },
      async resume() {
        if (!ctx.db) return;
        for (const id of accountsOf(kind)) if (runnable(kind, id)) startImport(kind, id, false);
        settle(kind);
      },
      runScheduled: (accountId, _generation, executionKey) =>
        runScheduledCheck(ctx, executionKey, async (signal) => {
          const key = getSourceAccount(db(), accountId).account_key;
          const state = port.state(key);
          // A needs-update account runs only the recovery check of the source that stopped it (D7).
          if (!scheduledBrowserRunAllowed(state, accountId))
            return {
              state: 'blocked',
              reason: 'reconnect-required',
              errorCode: state === 'needs-update' ? 'needs-update' : 'sign-in-needed',
            };
          if (!appleImportAllowed(db(), kind))
            return { state: 'blocked', reason: 'unavailable', errorCode: 'apple-removal-pending' };
          const fileConnection = getSourceConnection(db(), accountId);
          if (kind === 'apple-mail' && fileConnection.enabled && fileConnection.generation === _generation)
            startFiles(accountId);
          // The schedule records the outcome of the check; the row reads it from the sync status (D10).
          const result = await ctx.backfill(
            await spec(kind, accountId),
            signal,
            'automatic',
            SCHEDULED_COMMITTED_PAGES,
          );
          const afterFiles = getSourceConnection(db(), accountId);
          if (kind === 'apple-mail' && afterFiles.enabled && afterFiles.generation === _generation)
            startFiles(accountId);
          return {
            state: result.yielded ? 'yielded' : 'completed',
            ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
          };
        }),
      // A copy removal that failed earlier (a record a narrowed window dropped) is retried even while Mail stays disconnected.
      ...(kind === 'apple-mail'
        ? { afterReplay: async () => (ctx.db ? cleanupAppleMailFiles(ctx.db, filesRoot()) : undefined) }
        : {}),
      accountLabel: () => (ctx.db ? (heldAppleAccount(ctx.db) ?? undefined) : undefined),
      // Settings' row of the source's 1 account: its record count and its state, from the Apple session first (D7).
      statusExtras: (facts) => {
        const d = ctx.db;
        if (!d || !facts) return {};
        const accounts = sourceAccountIds(d, kind).map((id) => {
          const account = getSourceAccount(d, id);
          const connection = getSourceConnection(d, id);
          const session = port.state(account.account_key) ?? 'sign-in-needed';
          const running = ctx.runs.running(runSlot(kind, id)) !== null;
          // The failure of the last run, from the sync status (D10). A running import and a stopped session say more.
          const failure =
            connection.phase !== 'deleting' && connection.enabled && session === 'connected' && !running
              ? accountRowFailure(d, id)
              : null;
          const state: NonNullable<ConnectorState['accounts']>[number]['state'] =
            connection.phase === 'deleting'
              ? 'cleanup-pending'
              : !connection.enabled
                ? 'disconnected-retained'
                : session !== 'connected'
                  ? session
                  : running
                    ? 'importing'
                    : failure !== null
                      ? 'interrupted'
                      : 'connected';
          return {
            id,
            key: account.account_key,
            label: account.label || account.account_key,
            count: facts[id] ? statusRecordCount(facts, id) : 0,
            state,
            ...(failure !== null ? { message: sourceFailureText(failure, kind, { run: true }) } : {}),
          };
        });
        return { accounts };
      },
      retention: {
        async quiesce(accountId) {
          const ids = accountId === undefined ? (ctx.db ? sourceAccountIds(ctx.db, kind) : []) : [accountId];
          const keys = ids.flatMap((id) => [runSlot(kind, id), ...(kind === 'apple-mail' ? [filesSlot(id)] : [])]);
          for (const key of keys) ctx.runs.abort(key);
          for (const key of keys) await settleBounded(ctx.runs.running(key));
        },
        release() {
          // No credential: the session goes with the browser account (D11), and nothing is signed out at Apple.
        },
        async cleanupFiles(accountId) {
          if (kind === 'apple-mail') await cleanupAppleMailAccountFiles(db(), filesRoot(), accountId);
        },
        /**
         * Deleted Apple Contacts cards leave tombstones for the Contact projection; the deletion is final only once it
         * has removed their associations. Until then it stays pending, and boot replays it rather than leaving ghost
         * people.
         */
        ...(kind === 'apple-contacts'
          ? {
              settle: (accountId: string) =>
                settleAppleContactsDeletion(db(), accountId, () => worker.projectContacts(phoneRegion())),
            }
          : {}),
      },
    };
  }

  return {
    module: moduleOf,
    retryFiles(accountId) {
      if (!ctx.db || ctx.runs.running(filesSlot(accountId))) return;
      if (
        enabledSourceAccountIdsWithKey(ctx.db, ['apple-mail'], getSourceAccount(ctx.db, accountId).account_key).length
      )
        startFiles(accountId);
    },
  };
}
