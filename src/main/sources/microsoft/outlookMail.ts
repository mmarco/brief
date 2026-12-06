/**
 * Outlook Mail in main (add-microsoft-outlook-mail): Add Microsoft account signs in with the basics, then asks for
 * mail as its own step (D134); each account's consent state is stored and never retried by Brief (D135); explicit
 * imports renew the access token while the walk yields for expiry (D141); boot resumes, the scheduler checks and
 * file downloads drain only for granted accounts; Disconnect forgets the local credential (D138).
 */
import type { Db } from '../../../db/index.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { retentionConflict } from '../../../db/source/sourceRetentionOperations.js';
import { microsoftAccountType } from '../../../source/accountKeys.js';
import {
  deleteMicrosoftAccount,
  deleteMicrosoftConsent,
  microsoftAccount,
  microsoftAccounts,
  microsoftConsent,
  microsoftKeyOfAccount,
  microsoftSiblingCredentialNeeded,
  microsoftSiblingSourceHeld,
  setMicrosoftConsent,
  upsertMicrosoftAccount,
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
import {
  MICROSOFT_ADMIN_APPROVAL_TEXT,
  MICROSOFT_REVOKE_URL,
  MICROSOFT_SIGN_IN_ADMIN_TEXT,
} from '../../../shared/web/microsoft.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import { MicrosoftAuthError } from '../../microsoft/authPort.js';
import { approvalLink } from '../../microsoft/approvalLink.js';
import { consentStateOf, isKnownRefusal } from '../../microsoft/consentState.js';
import {
  MicrosoftAccountMismatchError,
  MicrosoftEncryptionUnavailableError,
  MicrosoftSignInCancelledError,
  MicrosoftSignInInProgressError,
  type CommitMicrosoftAccount,
} from '../../microsoft/microsoftConnection.js';
import { connectorStateDir, sourceFilesRoot, workDomainsFromEnv } from '../../env.js';
import { cleanupOutlookMailFiles } from '../../storage/outlookMailFileStore.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { describeSyncError, safeSyncError } from '../../sourceSyncErrors.js';
import type { BackfillSpec } from '../../workers/backfill-protocol.js';
import { drainFiles } from '../drainFiles.js';
import { runScheduledCheck, settleBounded, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import {
  microsoftClientId,
  microsoftConnection,
  microsoftNotConfigured,
  outlookMailFixtureMode,
} from './connection.js';
import { createMailWriteConsent } from '../../microsoft/mailWriteConsent.js';
import { createStarWriteConsent } from '../../microsoft/starWriteConsent.js';

export const OUTLOOK_ID = 'outlook-mail';
/** The one Microsoft sign-in slot: one sign-in or consent at a time, across accounts and sources. */
export const MICROSOFT_SIGN_IN_SLOT = 'microsoft:sign-in';
export const outlookSlot = (accountId: string): string => `outlook-mail:${accountId}`;
export const outlookFilesSlot = (accountId: string): string => `outlook-mail:files:${accountId}`;
/** Token renewals one explicit import makes while its walk keeps yielding for expiry (D141). */
const MAX_RENEWALS = 20;
const DAY_MS = 86_400_000;

type OutlookSpec = Extract<BackfillSpec, { kind: 'outlook-mail' }>;
type BackfillResult = Awaited<ReturnType<SourceContext['backfill']>>;
type AccountRow = NonNullable<ConnectorState['accounts']>[number];

/** What stopped an import or check, in plain words, by its allowlisted code (never the error's own text). */
const FAILURE_WORDS: Readonly<Record<string, string>> = {
  'outlook-mail-unavailable': 'Outlook was unavailable',
  'outlook-mail-rate-limited': 'Microsoft asked Brief to slow down',
  'outlook-mail-invalid-response': 'Microsoft could not serve this mailbox (the account may have no Outlook mailbox)',
  'outlook-mail-request-refused': 'Microsoft refused to read this mailbox',
  'outlook-mail-recovery-exhausted': 'Brief could not confirm some changes in this mailbox',
  'outlook-mail-delta-expired': "Microsoft no longer had this mailbox's change history",
  'outlook-mail-credential-rejected': "Microsoft rejected Brief's access to this mailbox",
  'outlook-mail-token-rejected': "Microsoft rejected Brief's access to this mailbox",
  'outlook-mail-token-expired': "Microsoft kept ending Brief's access before the import finished",
};

/** The row's message for a failed import or check: what failed, and how to recover. */
export function outlookFailureMessage(failure: unknown): string {
  const code = typeof failure === 'string' ? failure : safeSyncError(failure).code;
  const what =
    FAILURE_WORDS[code] ??
    (failure instanceof MicrosoftAuthError ? "Microsoft could not renew Brief's access" : 'something went wrong');
  return `Importing Outlook Mail stopped: ${what}. Brief will try again at the next check; or choose Reimport.`;
}

/** A sign-in that stopped without an answer: the user cancelled, closed the tab, or it timed out. */
const isCancel = (e: unknown): boolean =>
  e instanceof MicrosoftSignInCancelledError ||
  (e instanceof MicrosoftAuthError && (e.error === 'user_cancelled' || e.error === 'timed_out'));

/** Graph answered 401 on a token that had not expired (R1-I1): renewing it as is would only get the same token. */
const tokenRejected = (e: unknown): boolean => safeSyncError(e).code === 'outlook-mail-token-rejected';

/** Disconnected with keep: not enabled, not being deleted, and its Microsoft sign-in forgotten (a paused one keeps it). */
function keptAfterDisconnect(db: Db, accountId: string): boolean {
  const connection = getSourceConnection(db, accountId);
  if (connection.enabled || connection.phase === 'deleting') return false;
  return !microsoftConnection().exists(getSourceAccount(db, accountId).account_key);
}

export function createOutlookMailSource(ctx: SourceContext): {
  module: SourceModule;
  approvalLink(accountKey: string | null): string;
  retryFiles(accountId: string): void;
  mailWrite: ReturnType<typeof createMailWriteConsent>;
  starWrite: ReturnType<typeof createStarWriteConsent>;
} {
  const db = (): Db => {
    if (!ctx.db) throw new Error('DB not open');
    return ctx.db;
  };
  /** An enabled, idle Outlook account's generation, fencing a write consent; null while it may not be asked. */
  const accountGeneration = (key: string): number | null => {
    const account = enabledOutlookMailAccounts(db()).find((row) => row.account_key === key);
    if (!account) return null;
    const connection = getSourceConnection(db(), account.id);
    return connection.phase === 'idle' ? connection.generation : null;
  };
  /** Allow star sync (complete-uat-ws03-chat-threads-stars D7): Mail.ReadWrite, beside compose's write consent. */
  const starWrite = createStarWriteConsent({
    db,
    connection: microsoftConnection,
    now: Date.now,
    accountGeneration,
    changed: () => ctx.statusChanged?.(),
  });
  const mailWrite = createMailWriteConsent({
    db,
    connection: microsoftConnection,
    clientId: () => {
      const id = microsoftClientId();
      if (!id) throw new Error('outlook-mail-not-configured');
      return id;
    },
    now: Date.now,
    accountGeneration,
    changed: () => ctx.statusChanged?.(),
  });
  /** Microsoft refused even the sign-in basics (D134): the brand page explains and offers the generic link. */
  let signInBlocked = false;
  /** Accounts whose last import or check failed, with the row's message; cleared by the next successful run. */
  const failures = new Map<string, string>();
  const failed = (accountId: string, failure: unknown): void => {
    failures.set(accountId, outlookFailureMessage(failure));
    ctx.statusChanged?.();
  };

  const settle = (message?: string): ConnectorState => {
    const imports = !!ctx.db && enabledOutlookMailAccounts(ctx.db).length > 0;
    const error = message ?? (signInBlocked ? MICROSOFT_SIGN_IN_ADMIN_TEXT : undefined);
    return ctx.setStatus(OUTLOOK_ID, imports ? 'connected' : 'not-connected', error);
  };

  const runAccount = (accountId: string): OutlookMailSourceAccount => {
    const a = getSourceAccount(db(), accountId);
    return { id: a.id, key: a.account_key, generation: getSourceConnection(db(), a.id).generation };
  };

  /** One dispatch's spec: a fresh access token only, never the refresh token (D141). */
  async function spec(
    a: OutlookMailSourceAccount,
    account: MicrosoftAccount,
    step: 'metadata' | 'files',
    forceRefresh = false,
  ): Promise<OutlookSpec> {
    const token = await microsoftConnection().accessToken(account, 'outlook-mail', { forceRefresh });
    return {
      kind: 'outlook-mail',
      sourceAccount: a,
      address: account.address,
      fixture: !!outlookMailFixtureMode(),
      accessToken: token.accessToken,
      expiresAtMs: token.expiresAtMs,
      workDomains: workDomainsFromEnv(),
      backfillDays: outlookMailWindowDays(connectorStateDir(), account.key),
      step,
      ...(step === 'files' ? { maxFileJobs: 1 } : {}),
    };
  }

  /**
   * Microsoft refused this account's token: a consent state on that account only (D135), never retried here.
   * False for anything but D135's known refusals (a server or network error, secure storage): the caller treats it
   * as a transient failure, and the consent state is left as it was.
   */
  function refused(account: MicrosoftAccount, error: unknown): boolean {
    if (!isKnownRefusal(error)) return false;
    const state = consentStateOf(error);
    setMicrosoftConsent(
      db(),
      account.key,
      'outlook-mail',
      state === 'permission-missing' ? 'reconnect-needed' : state,
      Date.now(),
    );
    ctx.statusChanged?.();
    return true;
  }

  const granted = (key: string): boolean => microsoftConsent(db(), key, 'outlook-mail') === 'granted';

  /**
   * One metadata dispatch with a fresh token (D141). When Graph rejects a token that had not expired
   * (`outlook-mail-token-rejected`), the token is renewed once with a forced refresh and dispatched again; a second
   * rejection is `outlook-mail-credential-rejected`: the account reads Reconnect needed and is never retried
   * automatically (R1-I1). A refusal while renewing is the account's consent state (`refused`).
   */
  async function dispatchMetadata(
    a: OutlookMailSourceAccount,
    account: MicrosoftAccount,
    run: (s: OutlookSpec) => Promise<BackfillResult>,
    aborted: () => boolean,
  ): Promise<BackfillResult | 'refused' | 'credential-rejected'> {
    for (const forceRefresh of [false, true]) {
      let s: OutlookSpec;
      try {
        s = await spec(a, account, 'metadata', forceRefresh);
      } catch (e) {
        if (refused(account, e)) return 'refused';
        throw e;
      }
      try {
        return await run(s);
      } catch (e) {
        if (aborted() || !tokenRejected(e)) throw e;
      }
    }
    setMicrosoftConsent(db(), account.key, 'outlook-mail', 'reconnect-needed', Date.now());
    failed(a.id, 'outlook-mail-credential-rejected');
    return 'credential-rejected';
  }

  function startFiles(accountId: string, account: MicrosoftAccount): void {
    void drainFiles(ctx, {
      key: outlookFilesSlot(accountId),
      label: 'outlook-mail',
      tolerateFailures: true,
      settleQuietly: true,
      remaining: () => outlookMailRemainingFiles(db(), accountId),
      ready: () => granted(account.key) && !!getSourceConnection(db(), accountId).enabled,
      batch: async (signal) => {
        let s: OutlookSpec;
        try {
          s = await spec(runAccount(accountId), account, 'files');
        } catch (e) {
          // A refusal ends the drain (nothing moved); its state is on the row.
          if (refused(account, e)) return;
          throw e;
        }
        await ctx.backfill(s, signal, 'boot');
      },
    });
  }

  /**
   * The explicit import: renew the token and re-dispatch while the walk yields for expiry (D141), then the file
   * drain. Resolves once the first dispatch is on its way (or the run ended), never when the import finishes.
   */
  function startImport(a: OutlookMailSourceAccount, account: MicrosoftAccount): Promise<void> {
    const key = outlookSlot(a.id);
    if (ctx.runs.running(key) || ctx.runs.controller(key)) return Promise.resolve();
    const abort = new AbortController();
    ctx.runs.hold(key, abort);
    let dispatched: () => void = () => {};
    const started = new Promise<void>((resolve) => (dispatched = resolve));
    const run = (async (): Promise<void> => {
      try {
        let finished = false;
        for (let i = 0; i < MAX_RENEWALS && !abort.signal.aborted; i++) {
          const result = await dispatchMetadata(
            runAccount(a.id),
            account,
            (s) => {
              const pending = ctx.backfill(s, abort.signal, 'boot');
              dispatched();
              return pending;
            },
            () => abort.signal.aborted,
          );
          if (result === 'refused' || result === 'credential-rejected') return;
          const failure = result.accountOutcomes?.find((o) => o.state === 'failed');
          if (failure) {
            if (!abort.signal.aborted) failed(a.id, failure.errorCode ?? 'source-check-failed');
            return;
          }
          failures.delete(a.id);
          if (!result.yielded) {
            finished = true;
            break;
          }
        }
        if (abort.signal.aborted) return;
        // Renewals that never finished the walk are a failure the row shows, never a quiet Connected (R1-I1).
        if (!finished) {
          failed(a.id, 'outlook-mail-token-expired');
          return;
        }
        startFiles(a.id, account);
      } catch (e) {
        if (!abort.signal.aborted) {
          console.warn('[outlook-mail] import paused:', describeSyncError(e));
          failed(a.id, e);
        }
      } finally {
        dispatched();
        ctx.runs.drop(key, abort);
        ctx.statusChanged?.();
      }
    })();
    void ctx.runs.track(key, run);
    return started;
  }

  /** A verified sign-in's account row, committed before its token cache is saved (D136). */
  const commitAccount: CommitMicrosoftAccount = (signIn) =>
    upsertMicrosoftAccount(db(), signIn.account, signIn.addresses, Date.now());

  /** Grant mail for a held account: silently when Microsoft already granted it, else one interactive consent. */
  async function grant(
    account: MicrosoftAccount,
    signal: AbortSignal,
    canConnect: (key: string | null) => boolean,
  ): Promise<boolean> {
    try {
      await microsoftConnection().accessToken(account, 'outlook-mail');
    } catch {
      try {
        await microsoftConnection().ensureScope(account, 'outlook-mail', signal, canConnect, commitAccount);
      } catch (e) {
        if (isCancel(e) || signal.aborted) return false;
        // Only D135's known refusals are a consent state. A transient failure (server_error,
        // temporarily_unavailable, a network error) says nothing about the grant: a granted account stays granted,
        // and the caller shows the failed sign-in (R1-I2).
        if (isKnownRefusal(e)) {
          setMicrosoftConsent(db(), account.key, 'outlook-mail', consentStateOf(e), Date.now());
          return false;
        }
        throw e;
      }
    }
    setMicrosoftConsent(db(), account.key, 'outlook-mail', 'granted', Date.now());
    return true;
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
          settingsUrl: MICROSOFT_REVOKE_URL[type],
          microsoft: { accountType: type, tenantDomain: null },
        };
      });
    const rows = held.map((account): AccountRow => {
      const stored = outlook.get(account.key);
      const connection = stored ? getSourceConnection(d, stored.id) : null;
      const consent = microsoftConsent(d, account.key, 'outlook-mail');
      // Settings passes the retrieval worker's facts (never a count on main in their place); source actions' rows count here.
      const count = stored ? (facts ? statusRecordCount(facts, stored.id) : outlookMailMessageCount(d, stored.id)) : 0;
      const running = stored ? ctx.runs.running(outlookSlot(stored.id)) !== null : false;
      const state: AccountRow['state'] =
        connection?.phase === 'deleting'
          ? 'cleanup-pending'
          : stored && connection && !connection.enabled
            ? // Cancel keeps the credential (paused); Disconnect forgets it, leaving the records (D138).
              microsoftConnection().exists(account.key)
              ? 'paused'
              : 'disconnected-retained'
            : consent === 'admin-approval-needed'
              ? 'admin-approval-needed'
              : consent === 'reconnect-needed'
                ? 'reconnect-needed'
                : consent !== 'granted' || !stored
                  ? 'scope-missing'
                  : !running && failures.has(stored.id)
                    ? 'interrupted'
                    : running || !outlookMailImported(d, stored.id)
                      ? 'importing'
                      : 'connected';
      const message =
        state === 'admin-approval-needed'
          ? MICROSOFT_ADMIN_APPROVAL_TEXT
          : state === 'scope-missing'
            ? 'Permission missing'
            : state === 'interrupted'
              ? failures.get(stored!.id)
              : undefined;
      return {
        id: stored?.id ?? '',
        key: account.key,
        label: account.address,
        count,
        state,
        ...(message ? { message } : {}),
        settingsUrl: MICROSOFT_REVOKE_URL[account.type],
        microsoft: {
          accountType: account.type,
          tenantDomain: account.tenantDomain,
          mailWrite: mailWrite.mailWriteStatus(account.key),
          // Whether the user's stars reach this account's Outlook flags (D7); named only while it reads mail.
          ...(stored && consent === 'granted'
            ? { starSync: starWrite.starSyncGranted(account.key) ? ('allowed' as const) : ('not-enabled' as const) }
            : {}),
        },
      };
    });
    return [...rows, ...deleting];
  }

  const module: SourceModule = {
    kind: 'outlook-mail',
    boot: 'detached',
    async connect(options) {
      if (!microsoftClientId()) return ctx.setStatus(OUTLOOK_ID, 'not-connected', microsoftNotConfigured());
      if (ctx.runs.controller(MICROSOFT_SIGN_IN_SLOT) || microsoftConnection().signInPending())
        return { ...settle(), error: new MicrosoftSignInInProgressError().message };
      const abort = new AbortController();
      ctx.runs.hold(MICROSOFT_SIGN_IN_SLOT, abort);
      const canConnect = (key: string | null): boolean =>
        !!ctx.db &&
        (options?.isCurrent?.() ?? true) &&
        (key === null || !retentionConflict(ctx.db, 'outlook-mail', undefined, key));
      try {
        const stateDir = connectorStateDir();
        let account = options?.accountKey ? microsoftAccount(db(), options.accountKey) : null;
        if (options?.accountKey && !account) return settle('That Microsoft account is not held by Brief.');
        if (!account) {
          let signIn;
          try {
            signIn = await microsoftConnection().addAccount(abort.signal, canConnect, commitAccount);
          } catch (e) {
            if (e instanceof MicrosoftAuthError && consentStateOf(e) === 'admin-approval-needed') {
              signInBlocked = true;
              return settle();
            }
            throw e;
          }
          signInBlocked = false;
          account = signIn.account;
          // A new account takes the window chosen now, else the default the next Connect offers.
          if (options?.backfillDays === undefined)
            writeOutlookMailWindow(stateDir, outlookMailWindowDays(stateDir, account.key), account.key);
        }
        if (options?.backfillDays !== undefined) writeOutlookMailWindow(stateDir, options.backfillDays, account.key);
        if (!(await grant(account, abort.signal, canConnect))) return settle();
        if (abort.signal.aborted || !canConnect(account.key)) return settle();
        const lower = Date.now() - outlookMailWindowDays(stateDir, account.key) * DAY_MS;
        const a = activateOutlookMail(db(), account.key, account.address, lower);
        void startImport(a, account);
        return settle();
      } catch (e) {
        if (isCancel(e) || abort.signal.aborted) return settle();
        if (
          e instanceof MicrosoftAccountMismatchError ||
          e instanceof MicrosoftEncryptionUnavailableError ||
          e instanceof MicrosoftSignInInProgressError
        )
          return settle(e.message);
        console.warn('[outlook-mail] sign-in failed:', describeSyncError(e));
        return settle('Microsoft sign-in failed. Try again.');
      } finally {
        ctx.runs.drop(MICROSOFT_SIGN_IN_SLOT, abort);
        ctx.statusChanged?.();
      }
    },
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
    /** Boot: every enabled account whose mail is granted and whose credential is held; nothing is asked (D135). */
    async resume() {
      if (!ctx.db || !microsoftClientId()) return;
      const starts: Promise<void>[] = [];
      for (const stored of enabledOutlookMailAccounts(db())) {
        const account = microsoftAccount(db(), stored.account_key);
        if (!account || !granted(account.key) || !microsoftConnection().exists(account.key)) continue;
        starts.push(startImport(runAccount(stored.id), account));
      }
      settle();
      await Promise.all(starts);
    },
    runScheduled: (accountId, generation, executionKey) =>
      runScheduledCheck(ctx, executionKey, async (signal) => {
        const key = microsoftKeyOfAccount(db(), accountId);
        const account = key ? microsoftAccount(db(), key) : null;
        // A state other than granted is never checked, and nothing is asked of Microsoft for it (D135).
        if (!account || !granted(account.key))
          return { state: 'blocked', reason: 'reconnect-required', errorCode: 'microsoft-consent-required' };
        if (!microsoftClientId())
          return { state: 'blocked', reason: 'unavailable', errorCode: 'outlook-mail-not-configured' };
        let result;
        try {
          result = await dispatchMetadata(
            { id: accountId, key: account.key, generation },
            account,
            (s) => ctx.backfill(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES),
            () => signal.aborted,
          );
        } catch (e) {
          // Shown on the row too; the scheduler records the failure and plans the retry.
          if (!signal.aborted) failed(accountId, e);
          throw e;
        }
        if (result === 'refused' || result === 'credential-rejected')
          return { state: 'blocked', reason: 'reconnect-required', errorCode: 'outlook-mail-credential-rejected' };
        const failure = result.accountOutcomes?.find((o) => o.state === 'failed');
        if (failure) failed(accountId, failure.errorCode ?? 'source-check-failed');
        else if (failures.delete(accountId)) ctx.statusChanged?.();
        startFiles(accountId, account);
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      }),
    statusExtras: (facts) => ({ accounts: accountRows(facts) }),
    // A disabled account whose sign-in Brief forgot was disconnected with keep; one that keeps it is only paused by
    // Cancel (the same rule as its Settings row). Only a kept message reads as retained.
    contentDetail: (detail) =>
      detail.source === 'outlook-mail' && ctx.db
        ? { ...detail, retained: !!detail.accountId && keptAfterDisconnect(ctx.db, detail.accountId) }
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
        // A disconnected account's last failure is no longer its row's news (keep or delete).
        for (const accountId of scope.accountIds) failures.delete(accountId);
        for (const key of scope.accountKeys) {
          if (!microsoftSiblingCredentialNeeded(db(), key, 'outlook-mail')) microsoftConnection().forget(key);
          if (mode === 'delete') {
            forgetOutlookMailWindow(connectorStateDir(), key);
            // The Microsoft account goes only with its last source; otherwise only this source's consent does.
            if (microsoftSiblingSourceHeld(db(), key, 'outlook-mail'))
              deleteMicrosoftConsent(db(), key, 'outlook-mail');
            else deleteMicrosoftAccount(db(), key);
          }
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
    mailWrite,
    starWrite,
    /** The administrator-consent address (D135): the account's own tenant, or `organizations` when sign-in itself is blocked. */
    approvalLink(accountKey: string | null): string {
      const clientId = microsoftClientId();
      if (!clientId) throw new Error('outlook-mail-not-configured');
      if (accountKey === null) return approvalLink('organizations', 'outlook-mail', clientId, true);
      const account = microsoftAccount(db(), accountKey);
      if (!account) throw new Error('microsoft-account-unknown');
      return approvalLink(account.tenantId, 'outlook-mail', clientId);
    },
    /** A Retry in Content re-queued one of this account's files: drain them now, as Gmail's Retry does. */
    retryFiles(accountId: string): void {
      if (!ctx.db || ctx.runs.running(outlookFilesSlot(accountId))) return;
      if (getSourceAccount(db(), accountId).source !== 'outlook-mail') return;
      const key = microsoftKeyOfAccount(db(), accountId);
      const account = key ? microsoftAccount(db(), key) : null;
      // startFiles' drain runs only while the account is enabled and its mail is granted (D135).
      if (account) startFiles(accountId, account);
    },
  };
}
