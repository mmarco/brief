/**
 * Outlook Mail in main (add-microsoft-outlook-mail, add-browser-session-sources task 7.4): Add Microsoft account signs
 * in through the visible browser window (D3), and the account's runs read its Outlook web app page. Boot resumes, the
 * scheduler checks and file downloads drain only for accounts whose browser session is connected; Disconnect releases
 * the account's session (D11).
 */
import type { Db } from '../../../db/index.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { retentionConflict } from '../../../db/source/sourceRetentionOperations.js';
import { microsoftAccountType } from '../../../source/accountKeys.js';
import {
  deleteMicrosoftAccount,
  microsoftAccount,
  microsoftAccounts,
  microsoftKeyOfAccount,
  microsoftSiblingSourceHeld,
  type MicrosoftAccount,
} from '../../../db/microsoft/microsoftAccounts.js';
import {
  activateOutlookMail,
  disableOutlookMailAccount,
  enabledOutlookMailAccounts,
  outlookMailAccounts,
  outlookMailImported,
  outlookMailMessageCount,
  type OutlookMailSourceAccount,
} from '../../../db/outlook-mail/outlookMailAccounts.js';
import { outlookMailCleanupPage, outlookMailRemainingFiles } from '../../../db/outlook-mail/outlookMailFiles.js';
import {
  forgetOutlookMailWindow,
  outlookMailWindowDays,
  writeOutlookMailWindow,
} from '../../../connectors/outlook-mail/config.js';
import { accountRowFailure } from '../../../db/source/sourceSyncStatus.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import { SOURCE_DESCRIPTORS } from '../../../shared/web/sourceDescriptors.js';
import { failureProviderName, failureText } from '../../../shared/web/sourceFailureCopy.js';
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import { connectorStateDir, sourceFilesRoot, workDomainsFromEnv } from '../../env.js';
import { cleanupOutlookMailFiles } from '../../storage/outlookMailFileStore.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { describeSyncError, safeSyncError } from '../../sourceSyncErrors.js';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol.js';
import { recordExplicitSyncResult } from '../../sourceSyncRuntime.js';
import { drainFiles } from '../drainFiles.js';
import { runScheduledCheck, settleBounded, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import {
  holdBrowserMicrosoftAccount,
  microsoftBrowserAccount,
  OUTLOOK_SIGN_IN_BUSY,
  type MicrosoftBrowserPort,
} from './browserOutlook.js';
import { scheduledBrowserRunAllowed } from '../../browser-session/checkRuns.js';

export const OUTLOOK_ID = 'outlook-mail';
/** The one Microsoft sign-in slot: one sign-in at a time, across accounts and sources. */
export const MICROSOFT_SIGN_IN_SLOT = 'microsoft:sign-in';
export const outlookSlot = (accountId: string): string => `outlook-mail:${accountId}`;
export const outlookFilesSlot = (accountId: string): string => `outlook-mail:files:${accountId}`;
/** Dispatches one explicit import makes while its walk keeps yielding after its committed pages. */
const MAX_DISPATCHES = 20;
/** The failure of an import whose dispatches all yielded (review S11). */
const OUTLOOK_UNFINISHED = 'outlook-mail-unfinished';
const DAY_MS = 86_400_000;

type OutlookSpec = Extract<BackfillSpec, { kind: 'outlook-mail' }>;
type AccountRow = NonNullable<ConnectorState['accounts']>[number];

/**
 * The row's message for a failed import or check, from the one catalog of failure texts (make-source-imports-resilient
 * D11): what failed, and how to recover. A failure of a part of the mail says that Outlook Mail is connected, so it
 * does not read as a lost connection (owner report of 2026-12-08). Never the error's own text. `run`: the code is the
 * recorded failure of a run, which stopped, so an item code reads as a stopped import too (review M6).
 */
export function outlookFailureMessage(failure: unknown, o: { run?: boolean } = {}): string {
  const code = typeof failure === 'string' ? failure : safeSyncError(failure).code;
  return failureText(code, {
    provider: failureProviderName('outlook-mail'),
    source: SOURCE_DESCRIPTORS['outlook-mail'].displayName,
    ...(o.run === true ? { run: true } : {}),
  });
}

/**
 * Disconnected with keep: not enabled, not being deleted, and its browser session released (a paused one keeps it).
 */
function keptAfterDisconnect(db: Db, accountId: string, browser: MicrosoftBrowserPort): boolean {
  const connection = getSourceConnection(db, accountId);
  if (connection.enabled || connection.phase === 'deleting') return false;
  return browser.state(getSourceAccount(db, accountId).account_key) === null;
}

/**
 * Outlook Mail in main. `browser` is main's browser session for Microsoft accounts: accounts sign in, import, write and
 * flag through it, with no token and no consent (add-browser-session-sources task 7.4).
 */
export function createOutlookMailSource(
  ctx: SourceContext,
  browser: MicrosoftBrowserPort,
): {
  module: SourceModule;
  retryFiles(accountId: string): void;
} {
  const db = (): Db => {
    if (!ctx.db) throw new Error('DB not open');
    return ctx.db;
  };
  /** The account's browser state. */
  const browserState = (key: string) => browser.state(key);

  const settle = (message?: string): ConnectorState => {
    const imports = !!ctx.db && enabledOutlookMailAccounts(ctx.db).length > 0;
    return ctx.setStatus(OUTLOOK_ID, imports ? 'connected' : 'not-connected', message);
  };

  const runAccount = (accountId: string): OutlookMailSourceAccount => {
    const a = getSourceAccount(db(), accountId);
    return { id: a.id, key: a.account_key, generation: getSourceConnection(db(), a.id).generation };
  };

  /** One dispatch's spec: the account's browser session (task 7.4). */
  async function spec(
    a: OutlookMailSourceAccount,
    account: MicrosoftAccount,
    step: 'metadata' | 'files',
  ): Promise<OutlookSpec> {
    return {
      kind: 'outlook-mail',
      sourceAccount: a,
      address: account.address,
      workDomains: workDomainsFromEnv(),
      backfillDays: outlookMailWindowDays(connectorStateDir(), account.key),
      step,
      ...(step === 'files' ? { maxFileJobs: 1 } : {}),
      browser: await browser.spec(account.key),
    };
  }

  /** The account can run: its browser session is connected. */
  const granted = (key: string): boolean => browserState(key) === 'connected';

  function startFiles(accountId: string, account: MicrosoftAccount): void {
    void drainFiles(ctx, {
      key: outlookFilesSlot(accountId),
      label: 'outlook-mail',
      tolerateFailures: true,
      settleQuietly: true,
      remaining: () => outlookMailRemainingFiles(db(), accountId),
      ready: () => granted(account.key) && !!getSourceConnection(db(), accountId).enabled,
      batch: async (signal) => {
        await ctx.backfill(await spec(runAccount(accountId), account, 'files'), signal, 'boot');
      },
    });
  }

  /**
   * The explicit import: start eligible held files, then dispatch again while the walk yields after its committed pages. Resolves
   * once the first dispatch is on its way (or the run ended), never when the import finishes.
   */
  function startImport(a: OutlookMailSourceAccount, account: MicrosoftAccount): Promise<void> {
    const key = outlookSlot(a.id);
    if (ctx.runs.running(key) || ctx.runs.controller(key)) return Promise.resolve();
    const abort = new AbortController();
    ctx.runs.hold(key, abort);
    let dispatched: () => void = () => {};
    const started = new Promise<void>((resolve) => (dispatched = resolve));
    // Each dispatch records its outcome on the schedule row (make-source-imports-resilient D10), and the row reads its
    // failure from there. The run sets no text of its own.
    const run = (async (): Promise<void> => {
      try {
        startFiles(a.id, account);
        let finished = false;
        let last: { spec: OutlookSpec; result: RunBackfillResult } | null = null;
        for (let i = 0; i < MAX_DISPATCHES && !abort.signal.aborted; i++) {
          const dispatch = await spec(runAccount(a.id), account, 'metadata');
          const pending = ctx.backfill(dispatch, abort.signal, 'boot');
          dispatched();
          const result = await pending;
          last = { spec: dispatch, result };
          startFiles(a.id, account);
          if (result.accountOutcomes?.some((o) => o.state === 'failed')) return;
          if (!result.yielded) {
            finished = true;
            break;
          }
        }
        if (abort.signal.aborted) return;
        if (!finished) {
          // Dispatches that never finished the walk: the row says that the import did not finish, through the same
          // outcome record as any run (review S11). The next check goes on from the committed checkpoint.
          if (last && ctx.db) {
            const generation = getSourceConnection(ctx.db, a.id).generation;
            recordExplicitSyncResult(
              ctx.db,
              last.spec,
              {
                ...last.result,
                accountOutcomes: [{ accountId: a.id, generation, state: 'failed', errorCode: OUTLOOK_UNFINISHED }],
              },
              Date.now(),
            );
          }
          return;
        }
      } catch (e) {
        if (!abort.signal.aborted) console.warn('[outlook-mail] import paused:', describeSyncError(e));
      } finally {
        dispatched();
        ctx.runs.drop(key, abort);
        ctx.statusChanged?.();
      }
    })();
    void ctx.runs.track(key, run);
    return started;
  }

  function accountRows(facts?: SourceStatusFacts): AccountRow[] {
    if (!ctx.db) return [];
    const d = ctx.db;
    const outlook = new Map(outlookMailAccounts(d).map((a) => [a.account_key, a]));
    const held = microsoftAccounts(d);
    const heldKeys = new Set(held.map((a) => a.key));
    // A delete forgets the Microsoft account at release, before its records go: its row stays, as
    // cleanup-pending with Retry, until its deletion finishes (settings-brand-accounts "Pending deletion").
    const deleting = [...outlook.values()]
      .filter((a) => !heldKeys.has(a.account_key) && getSourceConnection(d, a.id).phase === 'deleting')
      .map((stored): AccountRow => {
        const type = microsoftAccountType(stored.account_key.slice(0, stored.account_key.indexOf(':')));
        return {
          id: stored.id,
          key: stored.account_key,
          label: stored.label ?? stored.account_key.slice(stored.account_key.indexOf(':') + 1),
          count: facts ? statusRecordCount(facts, stored.id) : outlookMailMessageCount(d, stored.id),
          state: 'cleanup-pending',
          microsoft: { accountType: type, tenantDomain: null },
        };
      });
    const rows = held.map((account): AccountRow => {
      const stored = outlook.get(account.key);
      const connection = stored ? getSourceConnection(d, stored.id) : null;
      const session = browserState(account.key);
      // Settings passes the retrieval worker's facts (never a count on main in their place); source actions' rows count here.
      const count = stored ? (facts ? statusRecordCount(facts, stored.id) : outlookMailMessageCount(d, stored.id)) : 0;
      const running = stored ? ctx.runs.running(outlookSlot(stored.id)) !== null : false;
      const failure = stored && !running ? accountRowFailure(d, stored.id) : null;
      const state: AccountRow['state'] =
        connection?.phase === 'deleting'
          ? 'cleanup-pending'
          : stored && connection && !connection.enabled
            ? // Cancel keeps the browser session (paused); Disconnect releases it, leaving the records (D11).
              session !== null
              ? 'paused'
              : 'disconnected-retained'
            : session !== 'connected'
              ? (session ?? 'sign-in-needed')
              : !stored
                ? 'available'
                : failure !== null
                  ? 'interrupted'
                  : running || !outlookMailImported(d, stored.id)
                    ? 'importing'
                    : 'connected';
      const message =
        state === 'interrupted' && failure !== null ? outlookFailureMessage(failure, { run: true }) : undefined;
      return {
        id: stored?.id ?? '',
        key: account.key,
        label: account.address,
        count,
        state,
        ...(message ? { message } : {}),
        microsoft: {
          accountType: account.type,
          tenantDomain: account.tenantDomain,
        },
      };
    });
    return [...rows, ...deleting];
  }

  /**
   * Add Microsoft account and Reconnect (task 7.4): the user signs in in the visible window, and the signed-in page's
   * address and tenant identify the account (microsoft-accounts). A closed window or a refused sign-in changes nothing.
   * A held account whose session is connected needs no sign-in to connect again.
   */
  async function connectAccount(options: Parameters<SourceModule['connect']>[0]): Promise<ConnectorState> {
    const port = browser;
    if (ctx.runs.controller(MICROSOFT_SIGN_IN_SLOT)) return { ...settle(), error: OUTLOOK_SIGN_IN_BUSY };
    const abort = new AbortController();
    ctx.runs.hold(MICROSOFT_SIGN_IN_SLOT, abort);
    const canConnect = (key: string | null): boolean =>
      !!ctx.db &&
      (options?.isCurrent?.() ?? true) &&
      (key === null || !retentionConflict(ctx.db, 'outlook-mail', undefined, key));
    try {
      const stateDir = connectorStateDir();
      // A session that the user chose after `several-signed-in` binds with no window, as a new account (D3).
      const chosen = options?.chooseSignedIn && options.accountKey ? options.accountKey : null;
      const held = options?.accountKey && !chosen ? microsoftAccount(db(), options.accountKey) : null;
      if (options?.accountKey && !chosen && !held) return settle('That Microsoft account is not held by Brief.');
      let account = held;
      if (!held || port.state(held.key) !== 'connected') {
        const result = await port
          .signIn(
            held
              ? {
                  provider: 'microsoft',
                  mode: 'reconnect',
                  expected: microsoftBrowserAccount(held.key),
                  signal: abort.signal,
                }
              : chosen
                ? {
                    provider: 'microsoft',
                    mode: 'choose',
                    expected: microsoftBrowserAccount(chosen),
                    signal: abort.signal,
                  }
                : { provider: 'microsoft', mode: 'connect', signal: abort.signal },
          )
          .catch((e: unknown) => {
            // The sign-in progress holds the outcome `failed`.
            console.warn('[outlook-mail] browser sign-in failed:', describeSyncError(e));
            return null;
          });
        // A result that binds no account writes no sentence: the connect block states its outcome from the sign-in
        // progress (clarify-source-connection-settings D2).
        if (!result) return settle();
        if (result.kind !== 'signed-in' || abort.signal.aborted || !canConnect(result.identity.accountKey))
          return settle();
        account = held ?? holdBrowserMicrosoftAccount(db(), result.identity, Date.now());
        // A new account takes the window chosen now, else the default the next Connect offers.
        if (!held && options?.backfillDays === undefined)
          writeOutlookMailWindow(stateDir, outlookMailWindowDays(stateDir, account.key), account.key);
      }
      if (!account) return settle();
      if (options?.backfillDays !== undefined) writeOutlookMailWindow(stateDir, options.backfillDays, account.key);
      if (abort.signal.aborted || !canConnect(account.key)) return settle();
      const lower = Date.now() - outlookMailWindowDays(stateDir, account.key) * DAY_MS;
      const a = activateOutlookMail(db(), account.key, account.address, lower);
      void startImport(a, account);
      return settle();
    } catch (e) {
      console.warn('[outlook-mail] browser sign-in failed:', describeSyncError(e));
      return settle('Microsoft sign-in failed. Try again.');
    } finally {
      ctx.runs.drop(MICROSOFT_SIGN_IN_SLOT, abort);
      ctx.statusChanged?.();
    }
  }

  const module: SourceModule = {
    kind: 'outlook-mail',
    boot: 'detached',
    connect: (options) => connectAccount(options),
    cancel(accountId) {
      if (accountId === undefined) ctx.runs.abort(MICROSOFT_SIGN_IN_SLOT);
      else {
        ctx.runs.abort(outlookSlot(accountId));
        ctx.runs.abort(outlookFilesSlot(accountId));
        if (ctx.db) disableOutlookMailAccount(ctx.db, accountId);
        ctx.statusChanged?.();
      }
      return settle();
    },
    /** Boot: every enabled account whose browser session is connected; nothing is asked. */
    async resume() {
      if (!ctx.db) return;
      const starts: Promise<void>[] = [];
      for (const stored of enabledOutlookMailAccounts(db())) {
        const account = microsoftAccount(db(), stored.account_key);
        if (!account || !granted(account.key)) continue;
        starts.push(startImport(runAccount(stored.id), account));
      }
      settle();
      await Promise.all(starts);
    },
    runScheduled: (accountId, generation, executionKey) =>
      runScheduledCheck(ctx, executionKey, async (signal) => {
        const key = microsoftKeyOfAccount(db(), accountId);
        const account = key ? microsoftAccount(db(), key) : null;
        // Only a connected session is checked, and nothing is asked of Microsoft for any other account (task 7.4). A
        // needs-update account runs only the recovery check of the source that stopped it (D7).
        if (!account || !scheduledBrowserRunAllowed(browserState(account.key), accountId))
          return {
            state: 'blocked',
            reason: 'reconnect-required',
            errorCode: account && browserState(account.key) === 'needs-update' ? 'needs-update' : 'sign-in-needed',
          };
        const fileConnection = getSourceConnection(db(), accountId);
        if (fileConnection.enabled && fileConnection.generation === generation) startFiles(accountId, account);
        // The scheduler records the outcome and plans the retry; the row reads its failure from that record (D10).
        const result = await ctx.backfill(
          await spec({ id: accountId, key: account.key, generation }, account, 'metadata'),
          signal,
          'automatic',
          SCHEDULED_COMMITTED_PAGES,
        );
        const afterFiles = getSourceConnection(db(), accountId);
        if (afterFiles.enabled && afterFiles.generation === generation) startFiles(accountId, account);
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      }),
    statusExtras: (facts) => ({ accounts: accountRows(facts) }),
    // A disabled account whose browser session Brief released was disconnected with keep; one that keeps it is only
    // paused by Cancel (the same rule as its Settings row). Only a kept message reads as retained.
    contentDetail: (detail) =>
      detail.source === 'outlook-mail' && ctx.db
        ? { ...detail, retained: !!detail.accountId && keptAfterDisconnect(ctx.db, detail.accountId, browser) }
        : detail,
    retention: {
      async quiesce(accountId) {
        const keys =
          accountId === undefined
            ? ctx.runs.keys('outlook-mail:')
            : [outlookSlot(accountId), outlookFilesSlot(accountId)];
        for (const key of keys) ctx.runs.abort(key);
        for (const key of keys) await settleBounded(ctx.runs.running(key));
      },
      release(mode, _replay, scope) {
        if (mode !== 'delete') return;
        for (const key of scope.accountKeys) {
          forgetOutlookMailWindow(connectorStateDir(), key);
          // The Microsoft account goes only with its last source.
          if (!microsoftSiblingSourceHeld(db(), key, 'outlook-mail')) deleteMicrosoftAccount(db(), key);
        }
      },
      async cleanupFiles(accountId) {
        await cleanupOutlookMailFiles(db(), sourceFilesRoot('outlook-mail'), accountId);
        if (outlookMailCleanupPage(db(), accountId).length) throw new Error('file-cleanup-pending');
      },
    },
  };

  return {
    module,
    /** A Retry in Content re-queued one of this account's files: drain them now, as Gmail's Retry does. */
    retryFiles(accountId: string): void {
      if (!ctx.db || ctx.runs.running(outlookFilesSlot(accountId))) return;
      if (getSourceAccount(db(), accountId).source !== 'outlook-mail') return;
      const key = microsoftKeyOfAccount(db(), accountId);
      const account = key ? microsoftAccount(db(), key) : null;
      // startFiles' drain runs only while the account is enabled and its browser session is connected.
      if (account) startFiles(accountId, account);
    },
  };
}
