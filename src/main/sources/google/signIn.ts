import { retentionConflict } from '../../../db/source/sourceRetentionOperations.js';
import { GOOGLE_SOURCES, type GoogleSource } from '../../../db/google/googleAccounts.js';
import { readGmailConfig, writeGmailWindow } from '../../../connectors/gmail/config.js';
import {
  GoogleAccountMismatchError,
  GoogleEncryptionUnavailableError,
  GoogleScopeLossError,
  GoogleSignInInProgressError,
  type SignInResult,
} from '../../google/googleConnection.js';
import { connectorStateDir } from '../../env.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { ConnectOptions } from '../module.js';
import { gmailCipher, gmailCredentials, gmailNotConfigured, googleConnection } from './group.js';
import { GMAIL_NO_SAFE_STORAGE, GOOGLE_SIGN_IN_IN_PROGRESS, gmailFailure } from './status.js';
import { SCOPE, SIGN_IN } from './model.js';
import type { SourceContext } from '../context.js';
import type { RunAccount } from './model.js';

export interface GoogleSignInHost {
  ctx: SourceContext;
  rowError(kind: GoogleSource, message: string): ConnectorState;
  settleRow(kind: GoogleSource): ConnectorState;
  ensureAdopted(): void;
  activate(kind: GoogleSource, key: string, fullReimport: boolean): RunAccount | null;
  start(kind: GoogleSource, account: RunAccount, fullReimport: boolean): Promise<void>;
}

const GOOGLE_SOURCE_LABEL: Record<GoogleSource, string> = {
  gmail: 'Gmail',
  'google-calendar': 'Google Calendar',
  'google-contacts': 'Google Contacts',
  'google-drive': 'Google Drive',
};

/** One consent slot across every Google source and account. */
export class GoogleSignIn {
  constructor(private readonly shared: GoogleSignInHost) {}

  signInFailure(kind: GoogleSource, err: unknown): ConnectorState {
    if (
      err instanceof GoogleAccountMismatchError ||
      err instanceof GoogleScopeLossError ||
      err instanceof GoogleSignInInProgressError
    )
      return this.shared.rowError(kind, err.message);
    if (err instanceof GoogleEncryptionUnavailableError) return this.shared.rowError(kind, GMAIL_NO_SAFE_STORAGE);
    const failed = gmailFailure(err);
    if (failed.kind === 'revoked') return this.shared.rowError(kind, failed.message);
    if (failed.status === 'not-connected') return this.shared.settleRow(kind);
    return this.shared.ctx.setStatus(kind, failed.status, failed.message);
  }

  async connect(kind: GoogleSource, options?: ConnectOptions): Promise<ConnectorState> {
    if (!gmailCredentials()) return this.shared.rowError(kind, gmailNotConfigured());
    if (!gmailCipher()) return this.shared.rowError(kind, GMAIL_NO_SAFE_STORAGE);
    if (this.shared.ctx.runs.controller(SIGN_IN) || googleConnection().signInPending())
      return {
        ...(this.shared.ctx.connectorStatus.get(kind) ?? { id: kind, status: 'not-connected' }),
        error: GOOGLE_SIGN_IN_IN_PROGRESS,
      };
    this.shared.ensureAdopted();
    const abort = new AbortController();
    this.shared.ctx.runs.hold(SIGN_IN, abort);
    let signIn: SignInResult;
    try {
      signIn = await this.request(kind, options, abort.signal);
    } catch (err) {
      return this.signInFailure(kind, err);
    } finally {
      this.shared.ctx.runs.drop(SIGN_IN, abort);
    }
    if (abort.signal.aborted) return this.shared.settleRow(kind);
    return this.activateGranted(kind, options, signIn);
  }

  private request(kind: GoogleSource, options: ConnectOptions | undefined, signal: AbortSignal): Promise<SignInResult> {
    const accountKey = options?.accountKey;
    const canConnect = (key: string | null): boolean =>
      !!this.shared.ctx.db &&
      (options?.isCurrent?.() ?? true) &&
      (key === null || !retentionConflict(this.shared.ctx.db, kind, undefined, key));
    if (options?.googlePermissions && accountKey !== undefined)
      return googleConnection().ensurePermissions(accountKey, signal, canConnect);
    return accountKey === undefined
      ? googleConnection().addAccount(signal, canConnect)
      : googleConnection().ensureScope(accountKey, SCOPE[kind], signal, canConnect);
  }

  private activateGranted(
    kind: GoogleSource,
    options: ConnectOptions | undefined,
    signIn: SignInResult,
  ): ConnectorState {
    const key = signIn.account;
    this.saveWindow(kind, key, options?.backfillDays);
    // Add Google account, a fresh credential and Grant access to all (a held
    // account sent through Google's consent) turn on every granted source of
    // that account. A disabled row cannot tell a source the user paused from
    // one a revoked credential stopped, so none is skipped. Connect of one
    // source whose access is already held turns on that source.
    const enable = options?.accountKey === undefined || signIn.fresh || signIn.asked ? GOOGLE_SOURCES : [kind];
    for (const each of enable) {
      if (!signIn.granted.has(SCOPE[each])) continue;
      const account = this.shared.activate(each, key, each === 'google-contacts');
      if (account) void this.shared.start(each, account, each === 'google-contacts');
    }
    for (const each of GOOGLE_SOURCES) this.shared.settleRow(each);
    this.shared.ctx.statusChanged?.();
    if (!signIn.granted.has(SCOPE[kind]))
      return this.shared.rowError(
        kind,
        `Google did not grant ${GOOGLE_SOURCE_LABEL[kind]} access. Grant access again and approve it.`,
      );
    return this.shared.ctx.connectorStatus.get(kind) ?? this.shared.settleRow(kind);
  }

  private saveWindow(kind: GoogleSource, key: string, days: number | undefined): void {
    const stateDir = connectorStateDir();
    // The window chosen at Connect is this account's; a new account takes the default.
    if (kind === 'gmail' && days !== undefined) writeGmailWindow(stateDir, days, key);
    else if (!(key in readGmailConfig(stateDir).accounts))
      writeGmailWindow(stateDir, readGmailConfig(stateDir).backfillDays, key);
  }
}
