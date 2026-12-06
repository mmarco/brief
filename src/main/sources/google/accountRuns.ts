import {
  getSourceAccount,
  getSourceConnection,
  setSourceEnabled,
  type SourceAccount,
} from '../../../db/source/sourceAccounts.js';
import { GOOGLE_SOURCES, type GoogleSource } from '../../../db/google/googleAccounts.js';
import { hasGoogleScope } from '../../../connectors/gmail/auth.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { dispatchGoogleSync, type GoogleSyncSource } from '../../google/googleSyncDispatch.js';
import { disableGoogleSourcesOnRevocation } from '../../google/googleRevocation.js';
import { connectorStateDir, workDomainsFromEnv } from '../../env.js';
import { gmailWindowDays } from '../../../connectors/gmail/config.js';
import { CLEANUP_PENDING_MSG, runScheduledCheck } from '../context.js';
import { GMAIL_NO_SAFE_STORAGE, GOOGLE_ACCOUNT_NEEDS_RECONNECT } from './status.js';
import {
  resolveGogBinaryPath,
  gogHomeDir,
  gmailFixtureMode,
  gmailCredentials,
  gmailCipher,
  gmailNotConfigured,
  googleConnection,
} from './group.js';
import { SCOPE, SIGN_IN, filesSlot, slot, type RunAccount } from './model.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceContext } from '../context.js';
import type { GoogleSourceBehavior, Live } from './model.js';

export interface GoogleRunHost {
  ctx: SourceContext;
  behavior(kind: GoogleSource): GoogleSourceBehavior;
  mark(kind: GoogleSource, key: string, next: Live | null): void;
  rowError(kind: GoogleSource, message: string): ConnectorState;
  settleRow(kind: GoogleSource): ConnectorState;
  /** Source behavior callbacks retain the existing public coordinator contract. */
  self: Parameters<GoogleSourceBehavior['failure']>[0];
}

/** Runs are fenced by the source account generation and use only that account's credential. */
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

  private async run(
    kind: GoogleSource,
    account: RunAccount,
    abort: AbortController,
    fullReimport: boolean,
  ): Promise<void> {
    const db = this.shared.ctx.db;
    if (!db) return;
    const credentials = gmailCredentials();
    if (!credentials) {
      this.shared.mark(kind, account.key, null);
      this.shared.rowError(kind, gmailNotConfigured());
      return;
    }
    if (!gmailCipher()) {
      this.shared.mark(kind, account.key, null);
      this.shared.rowError(kind, GMAIL_NO_SAFE_STORAGE);
      return;
    }
    const tokens = googleConnection().load(account.key);
    if (!tokens) {
      this.shared.mark(kind, account.key, { state: 'reconnect-needed', message: GOOGLE_ACCOUNT_NEEDS_RECONNECT });
      return;
    }
    if (!hasGoogleScope(tokens, SCOPE[kind])) {
      this.shared.mark(kind, account.key, null);
      return;
    }
    const started = Date.now();
    const result = await this.shared
      .behavior(kind)
      .run(this.shared.ctx, account, credentials, tokens, abort.signal, fullReimport);
    if (abort.signal.aborted) return;
    const current = getSourceConnection(db, account.id);
    if (!current.enabled || current.generation !== account.generation) return;
    console.log(
      `[${kind}] import done: ${kind === 'google-contacts' ? result.contactsSeen : result.contentSeen} records in ${Date.now() - started}ms`,
    );
    this.shared.mark(kind, account.key, null);
    this.shared.behavior(kind).completed?.(this.shared.self, db, account, result);
  }

  failure(kind: GoogleSource, key: string, err: unknown): void {
    const message = (err as Error | null)?.message ?? String(err);
    if ((err as { name?: string } | null)?.name === 'GmailAuthRevokedError') {
      this.credentialRevoked(key, message);
      return;
    }
    this.shared.behavior(kind).failure(this.shared.self, key, err);
  }

  /** Stop only this account; its committed records stay and reconnect state lasts until relaunch. */
  credentialRevoked(key: string, message: string): void {
    if (this.shared.ctx.db) disableGoogleSourcesOnRevocation(this.shared.ctx.db, key);
    googleConnection().forget(key);
    console.warn("[google] an account's access was revoked or expired:", message);
    for (const kind of GOOGLE_SOURCES) this.shared.mark(kind, key, { state: 'reconnect-needed', message });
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
      const result = await dispatchGoogleSync(source, account, generation, this.scheduledPorts(key), signal);
      this.shared.behavior(source).scheduled?.(this.shared.self, db, { id: account.id, key, generation }, result);
      return result;
    });
  }

  private scheduledPorts(key: string): Parameters<typeof dispatchGoogleSync>[3] {
    return {
      credential: () => {
        const credentials = gmailCredentials(),
          tokens = googleConnection().load(key);
        return credentials && tokens ? { credentials, tokens } : null;
      },
      hasScope: (tokens, kind) => hasGoogleScope(tokens, SCOPE[kind]),
      backfill: (spec, runSignal) => this.shared.ctx.backfill(spec, runSignal, 'automatic', SCHEDULED_COMMITTED_PAGES),
      revoked: () => this.credentialRevoked(key, 'google-credential-revoked'),
      gmailPaths: () => ({ gogBinaryPath: resolveGogBinaryPath(), gogHome: gogHomeDir() }),
      gmailWindowDays: () => gmailWindowDays(connectorStateDir(), key),
      workDomains: () => workDomainsFromEnv(),
      fixture: () => !!gmailFixtureMode(),
    };
  }
}
