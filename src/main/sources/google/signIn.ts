import { retentionConflict } from '../../../db/source/sourceRetentionOperations.js';
import { GOOGLE_SOURCES, googleSourceAccounts, type GoogleSource } from '../../../db/google/googleAccounts.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { readGmailConfig, writeGmailWindow } from '../../../connectors/gmail/config.js';
import { connectorStateDir } from '../../env.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { ConnectOptions } from '../module.js';
import { GOOGLE_SIGN_IN_IN_PROGRESS } from './status.js';
import { SIGN_IN } from './model.js';
import type { SourceContext } from '../context.js';
import type { RunAccount } from './model.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { CHROME_NECESSARY, googleBrowserAccount, type GoogleBrowserPort } from './browserGmail.js';

export interface GoogleSignInHost {
  ctx: SourceContext;
  rowError(kind: GoogleSource, message: string): ConnectorState;
  settleRow(kind: GoogleSource): ConnectorState;
  activate(kind: GoogleSource, key: string, fullReimport: boolean): RunAccount | null;
  start(kind: GoogleSource, account: RunAccount, fullReimport: boolean): Promise<void>;
  /** Main's browser session, for the Google apps on the browser path (add-browser-session-sources tasks 4.5, 6.6). */
  readonly browser: GoogleBrowserPort | null;
}

/** One sign-in slot across every Google source and account. */
export class GoogleSignIn {
  constructor(private readonly shared: GoogleSignInHost) {}

  /**
   * Connect and Reconnect (add-browser-session-sources D3, D13, tasks 4.5 and 6.6). No consent and no token file. The
   * sign-in writes the account's browser state; a refused or closed sign-in changes no account.
   *
   * - Add Google account signs a new account in and enables its Gmail, Google Calendar, Google Contacts and Google
   *   Drive. An account that Brief already holds with an enabled app is a sign-in
   *   again: only its enabled apps resume.
   * - Reconnect signs the named account in again and resumes every enabled app of it. A Drive that is off by the user's
   *   choice stays off.
   * - Connect on the row of an app of a connected account opens no window: it turns that app on (D13: Connect on the
   *   Drive row).
   */
  async connect(kind: GoogleSource, options?: ConnectOptions): Promise<ConnectorState> {
    const browser = this.shared.browser;
    // No sign-in starts and no progress is reported: the row says why.
    if (!browser) return this.shared.rowError(kind, CHROME_NECESSARY);
    const db = this.shared.ctx.db;
    const expected = options?.accountKey;
    // The account block's Reconnect asks for the account (`googlePermissions`); a row's Connect does not.
    if (
      expected !== undefined &&
      !options?.googlePermissions &&
      browser.state(googleBrowserAccount(expected).accountKey) === 'connected'
    ) {
      if (!db || retentionConflict(db, kind, undefined, expected) || (options?.isCurrent && !options.isCurrent()))
        return this.shared.settleRow(kind);
      this.saveWindow(kind, expected, options?.backfillDays);
      const account = this.shared.activate(kind, expected, kind === 'google-contacts');
      if (account) void this.shared.start(kind, account, kind === 'google-contacts');
      this.shared.ctx.statusChanged?.();
      return this.shared.ctx.connectorStatus.get(kind) ?? this.shared.settleRow(kind);
    }
    if (this.shared.ctx.runs.controller(SIGN_IN))
      return {
        ...(this.shared.ctx.connectorStatus.get(kind) ?? { id: kind, status: 'not-connected' }),
        error: GOOGLE_SIGN_IN_IN_PROGRESS,
      };
    const abort = new AbortController();
    this.shared.ctx.runs.hold(SIGN_IN, abort);
    let result: Awaited<ReturnType<GoogleBrowserPort['signIn']>>;
    try {
      result = await browser.signIn(
        expected === undefined
          ? { provider: 'google', mode: 'connect', signal: abort.signal }
          : {
              provider: 'google',
              mode: options?.chooseSignedIn ? 'choose' : 'reconnect',
              expected: googleBrowserAccount(expected),
              signal: abort.signal,
            },
      );
    } catch (err) {
      // The sign-in progress holds the outcome `failed`, and the connect block states it (D2). The row says nothing.
      console.warn(`[${kind}] browser sign-in failed:`, describeSyncError(err));
      return this.shared.settleRow(kind);
    } finally {
      this.shared.ctx.runs.drop(SIGN_IN, abort);
    }
    // A result that binds no account changes no row: the connect block states its outcome from the sign-in progress
    // (clarify-source-connection-settings D2), so the row writes no sentence of its own.
    if (result.kind !== 'signed-in' || (options?.isCurrent && !options.isCurrent())) return this.shared.settleRow(kind);
    const key = result.identity.accountKey;
    if (!db) return this.shared.settleRow(kind);
    this.saveWindow(kind, key, options?.backfillDays);
    if (((expected === undefined || options?.chooseSignedIn) && !this.heldWithEnabledApp(key)) || !this.held(key)) {
      // A new account (D13): its four apps start together, Drive with them. A named account that Brief does not hold
      // yet is a new account too: resuming it would leave a connected session with no app.
      for (const each of GOOGLE_SOURCES) {
        if (retentionConflict(db, each, undefined, key)) continue;
        const account = this.shared.activate(each, key, each === 'google-contacts');
        if (account) void this.shared.start(each, account, each === 'google-contacts');
      }
    } else this.resumeAccount(key);
    for (const each of GOOGLE_SOURCES) this.shared.settleRow(each);
    this.shared.ctx.statusChanged?.();
    return this.shared.ctx.connectorStatus.get(kind) ?? this.shared.settleRow(kind);
  }

  /** True when Brief holds any app of the Google account, enabled or not. */
  private held(key: string): boolean {
    const db = this.shared.ctx.db;
    return !!db && Object.values(googleSourceAccounts(db, key)).some((account) => account !== undefined);
  }

  /** True when Brief holds the Google account with at least 1 enabled app. */
  private heldWithEnabledApp(key: string): boolean {
    const db = this.shared.ctx.db;
    if (!db) return false;
    return Object.values(googleSourceAccounts(db, key)).some(
      (account) => account !== undefined && getSourceConnection(db, account.id).enabled === 1,
    );
  }

  /**
   * After a Reconnect, a sign-in again or a repair (D17): every enabled app of the account resumes from its committed
   * checkpoint. A disabled app, such as a Drive off by the user's choice, stays off.
   */
  resumeAccount(key: string): void {
    const db = this.shared.ctx.db;
    if (!db) return;
    const accounts = googleSourceAccounts(db, key);
    for (const each of GOOGLE_SOURCES) {
      const account = accounts[each];
      if (!account || getSourceConnection(db, account.id).enabled !== 1) continue;
      if (retentionConflict(db, each, undefined, key)) continue;
      const run = this.shared.activate(each, key, false);
      if (run) void this.shared.start(each, run, false);
    }
    for (const each of GOOGLE_SOURCES) this.shared.settleRow(each);
    this.shared.ctx.statusChanged?.();
  }

  private saveWindow(kind: GoogleSource, key: string, days: number | undefined): void {
    const stateDir = connectorStateDir();
    // The window chosen at Connect is this account's; a new account takes the default.
    if (kind === 'gmail' && days !== undefined) writeGmailWindow(stateDir, days, key);
    else if (!(key in readGmailConfig(stateDir).accounts))
      writeGmailWindow(stateDir, readGmailConfig(stateDir).backfillDays, key);
  }
}
