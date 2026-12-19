import {
  getSourceAccount,
  getSourceConnection,
  setSourceEnabled,
  type SourceAccount,
} from '../../../db/source/sourceAccounts.js';
import type { GoogleSource } from '../../../db/google/googleAccounts.js';
import { accountImporting } from '../../../db/source/accountImporting.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { dispatchGoogleSync, type GoogleSyncSource } from '../../google/googleSyncDispatch.js';
import { connectorStateDir, workDomainsFromEnv } from '../../env.js';
import { gmailWindowDays } from '../../../connectors/gmail/config.js';
import { CLEANUP_PENDING_MSG, runScheduledCheck } from '../context.js';
import { SIGN_IN, filesSlot, slot, type RunAccount } from './model.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceContext } from '../context.js';
import type { GoogleSourceBehavior, Live } from './model.js';
import { CHROME_NECESSARY, gmailBrowserState, type GoogleBrowserPort } from './browserGmail.js';
import type { RunBackfillResult } from '../../workers/backfill-protocol.js';
import { scheduledBrowserRunAllowed } from '../../browser-session/checkRuns.js';

export interface GoogleRunHost {
  ctx: SourceContext;
  browser?: GoogleBrowserPort | null;
  behavior(kind: GoogleSource): GoogleSourceBehavior;
  mark(kind: GoogleSource, key: string, next: Live | null): void;
  rowError(kind: GoogleSource, message: string): ConnectorState;
  settleRow(kind: GoogleSource): ConnectorState;
  /** Source behavior callbacks retain the existing public coordinator contract. */
  self: Parameters<GoogleSourceBehavior['failure']>[0];
}

/** Runs are fenced by the source account generation and read only that account's page. */
export class GoogleAccountRuns {
  constructor(private readonly shared: GoogleRunHost) {}

  runAccount(account: SourceAccount): RunAccount {
    return {
      id: account.id,
      key: account.account_key,
      generation: getSourceConnection(this.shared.ctx.db!, account.id).generation,
    };
  }

  activate(kind: GoogleSource, key: string, fullReimport: boolean): RunAccount | null {
    const db = this.shared.ctx.db;
    if (!db) throw new Error('DB not open');
    try {
      return this.shared.behavior(kind).activate(db, key, fullReimport);
    } catch {
      this.shared.rowError(kind, CLEANUP_PENDING_MSG);
      return null;
    }
  }

  start(kind: GoogleSource, account: RunAccount, fullReimport = false): Promise<void> {
    const key = slot(kind, account.id);
    const ctx = this.shared.ctx;
    const joined = ctx.runs.running<void>(key);
    if (joined) return joined;
    const abort = new AbortController();
    ctx.runs.hold(key, abort);
    // A Reimport is an import even for a caught-up account: Settings opens its entry (show-import-progress D2).
    if (fullReimport) ctx.importProgress?.markImport(kind, account.id);
    this.shared.mark(kind, account.key, { state: 'importing' });
    return ctx.runs.track(key, this.perform(kind, account, abort, fullReimport));
  }

  async perform(kind: GoogleSource, account: RunAccount, abort: AbortController, fullReimport: boolean): Promise<void> {
    const key = slot(kind, account.id);
    try {
      await this.run(kind, account, abort, fullReimport);
    } catch (err) {
      if (!abort.signal.aborted) this.failure(kind, account.key, err);
    } finally {
      this.shared.ctx.runs.drop(key, abort);
    }
  }

  /**
   * A run in the account's page (add-browser-session-sources task 4.5). Only a `connected` account runs; any other
   * browser state shows on the account's row and waits for Reconnect or Repair sign-ins.
   */
  private async run(
    kind: GoogleSource,
    account: RunAccount,
    abort: AbortController,
    fullReimport: boolean,
  ): Promise<void> {
    const db = this.shared.ctx.db;
    if (!db) return;
    if (gmailBrowserState(db, account.key) !== 'connected' || !this.shared.browser) {
      this.shared.mark(kind, account.key, null);
      if (!this.shared.browser) this.shared.rowError(kind, CHROME_NECESSARY);
      return;
    }
    let browser: Awaited<ReturnType<GoogleBrowserPort['spec']>>;
    try {
      browser = await this.shared.browser.spec(account.key);
    } catch {
      this.shared.mark(kind, account.key, null);
      this.shared.rowError(kind, CHROME_NECESSARY);
      return;
    }
    const started = Date.now();
    this.shared.behavior(kind).starting?.(this.shared.self, db, account);
    const result = await this.shared.behavior(kind).run(this.shared.ctx, account, browser, abort.signal, fullReimport);
    this.finished(kind, account, abort, result, started);
  }

  private finished(
    kind: GoogleSource,
    account: RunAccount,
    abort: AbortController,
    result: RunBackfillResult,
    started: number,
  ): void {
    const db = this.shared.ctx.db;
    if (!db || abort.signal.aborted) return;
    const current = getSourceConnection(db, account.id);
    if (!current.enabled || current.generation !== account.generation) return;
    console.log(
      `[${kind}] import done: ${kind === 'google-contacts' ? result.contactsSeen : result.contentSeen} records in ${Date.now() - started}ms`,
    );
    // The run records its end (Gmail: the walk complete) before the live state clears, so the status notice of the
    // clear reads the row's durable state and not "Importing now…".
    this.shared.behavior(kind).completed?.(this.shared.self, db, account, result);
    this.shared.mark(kind, account.key, null);
  }

  failure(kind: GoogleSource, key: string, err: unknown): void {
    this.shared.behavior(kind).failure(this.shared.self, key, err);
  }

  cancel(kind: GoogleSource, accountId?: string): ConnectorState {
    const db = this.shared.ctx.db;
    if (accountId === undefined) {
      this.shared.ctx.runs.abort(SIGN_IN);
      console.log('[google] sign-in cancel requested');
      return this.shared.settleRow(kind);
    }
    if (!db) return this.shared.settleRow(kind);
    const account = getSourceAccount(db, accountId);
    if (account.source !== kind) throw new Error('unknown-account');
    // Disable first, so the aborted run cannot write and boot does not resume it.
    setSourceEnabled(db, accountId, false);
    this.shared.ctx.runs.abort(slot(kind, accountId));
    if (kind === 'gmail') this.shared.ctx.runs.abort(filesSlot(accountId));
    console.log(`[${kind}] cancel requested for one account`);
    this.shared.mark(kind, account.account_key, null);
    return this.shared.ctx.connectorStatus.get(kind) ?? this.shared.settleRow(kind);
  }

  runScheduledGoogleSource(
    accountId: string,
    generation: number,
    source: GoogleSyncSource,
    executionKey: string,
  ): Promise<import('../../sourceSyncScheduler.js').SyncRunResult> {
    return runScheduledCheck(this.shared.ctx, executionKey, async (signal) => {
      const db = this.shared.ctx.db;
      if (!db) throw new Error('DB not open');
      const account = getSourceAccount(db, accountId);
      const key = account.account_key;
      const walking = accountImporting(db, source, accountId);
      const current = getSourceConnection(db, accountId);
      if (
        source === 'gmail' &&
        current.enabled &&
        current.generation === generation &&
        gmailBrowserState(db, key) === 'connected'
      )
        this.shared.behavior(source).starting?.(this.shared.self, db, { id: account.id, key, generation });
      const result = await dispatchGoogleSync(source, account, generation, this.scheduledPorts(key, accountId), signal);
      this.shared.behavior(source).scheduled?.(this.shared.self, db, { id: account.id, key, generation }, result);
      // A check that completed the first walk changed the row from Importing now… to Connected: Settings reads it again.
      // A routine check of a caught-up account sends nothing.
      if (walking && !accountImporting(db, source, accountId)) this.shared.ctx.statusChanged?.();
      return result;
    });
  }

  private scheduledPorts(key: string, accountId: string): Parameters<typeof dispatchGoogleSync>[3] {
    return {
      backfill: (spec, runSignal) => this.shared.ctx.backfill(spec, runSignal, 'automatic', SCHEDULED_COMMITTED_PAGES),
      gmailWindowDays: () => gmailWindowDays(connectorStateDir(), key),
      workDomains: () => workDomainsFromEnv(),
      browser: async () => {
        const db = this.shared.ctx.db;
        // A needs-update account runs only the recovery check of the source that stopped it (D7).
        if (!db || !scheduledBrowserRunAllowed(gmailBrowserState(db, key), accountId))
          return { blocked: 'reconnect-required' as const };
        if (!this.shared.browser) return { blocked: 'unavailable' as const };
        try {
          return await this.shared.browser.spec(key);
        } catch {
          return { blocked: 'unavailable' as const };
        }
      },
    };
  }
}
