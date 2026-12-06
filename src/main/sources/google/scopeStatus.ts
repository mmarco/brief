import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { liveSourceRecordCount } from '../../../db/source/sourceRecords.js';
import {
  GOOGLE_SOURCES,
  googleAccountKeys,
  googleSourceAccounts,
  type GoogleSource,
} from '../../../db/google/googleAccounts.js';
import type { GoogleScopeName } from '../../../connectors/gmail/auth.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceContext } from '../context.js';
import { googleConnection } from './group.js';
import { SCOPE, liveKey, type Live } from './model.js';

type AccountRow = NonNullable<ConnectorState['accounts']>[number];

/** Per-account Settings rows and the live state that cannot come from the database. */
export class GoogleScopeStatus {
  private readonly live = new Map<string, Live>();
  private readonly scopeSnapshots = new WeakMap<SourceStatusFacts, Map<string, Set<string>>>();

  constructor(private readonly ctx: SourceContext) {}

  clearAccount(key: string): void {
    for (const kind of GOOGLE_SOURCES) this.live.delete(liveKey(kind, key));
  }

  clearLive(kind: GoogleSource, key: string): void {
    this.live.delete(liveKey(kind, key));
  }

  mark(kind: GoogleSource, key: string, next: Live | null): void {
    if (next) this.live.set(liveKey(kind, key), next);
    else this.clearLive(kind, key);
    this.settleRow(kind);
    this.ctx.statusChanged?.();
  }

  settleRow(kind: GoogleSource, message?: string): ConnectorState {
    const db = this.ctx.db;
    const connected =
      !!db &&
      googleAccountKeys(db).some((key) => {
        const account = googleSourceAccounts(db, key)[kind];
        return account !== undefined && getSourceConnection(db, account.id).enabled === 1;
      });
    return this.ctx.setStatus(kind, connected ? 'connected' : 'not-connected', message);
  }

  rowError(kind: GoogleSource, message: string): ConnectorState {
    return this.ctx.setStatus(kind, 'error', message);
  }

  liveRecords(accountId: string): number {
    const db = this.ctx.db;
    return db ? liveSourceRecordCount(db, accountId) : 0;
  }

  /** Cache scope reads for one status snapshot so its four rows agree. */
  scopesFor(key: string, facts?: SourceStatusFacts): Set<string> {
    if (!facts) return googleConnection().granted(key);
    let scopes = this.scopeSnapshots.get(facts);
    if (!scopes) {
      scopes = new Map();
      this.scopeSnapshots.set(facts, scopes);
    }
    let value = scopes.get(key);
    if (!value) {
      value = googleConnection().granted(key);
      scopes.set(key, value);
    }
    return value;
  }

  /**
   * Whether a Gmail row's account may send (add-gmail-compose) and sync stars (complete-uat-ws03-chat-threads-stars
   * D7): named only on Gmail rows whose credential reads Gmail, and never part of the row's state.
   */
  private sending(
    kind: GoogleSource,
    key: string,
    credential: boolean,
    facts?: SourceStatusFacts,
  ): Pick<AccountRow, 'gmailSending' | 'gmailStarSync'> {
    if (kind !== 'gmail' || !credential) return {};
    const scopes = this.scopesFor(key, facts);
    if (!scopes.has(SCOPE.gmail)) return {};
    const held = (scope: GoogleScopeName) => (scopes.has(scope) ? 'allowed' : 'not-enabled');
    return { gmailSending: held('gmailCompose'), gmailStarSync: held('gmailModify') };
  }

  /** Include held Google accounts even before this source has an account row. */
  accountRows(kind: GoogleSource, facts?: SourceStatusFacts): AccountRow[] {
    const db = this.ctx.db;
    if (!db) return [];
    const connection = googleConnection();
    const rows: AccountRow[] = [];
    for (const key of googleAccountKeys(db)) {
      const account = googleSourceAccounts(db, key)[kind];
      const credential = connection.exists(key);
      const conn = account ? getSourceConnection(db, account.id) : null;
      const count = account ? (facts ? statusRecordCount(facts, account.id, true) : this.liveRecords(account.id)) : 0;
      const current = this.live.get(liveKey(kind, key));
      const base = {
        id: account?.id ?? '',
        key,
        label: key,
        count,
        ...(credential ? { googleConsentReview: connection.needsConsentReview(key) } : {}),
      };
      if (conn?.phase === 'deleting') {
        rows.push({ ...base, state: 'cleanup-pending' });
        continue;
      }
      if (current && (current.state !== 'importing' || conn?.enabled)) {
        rows.push({
          ...base,
          state: current.state,
          ...(current.message ? { message: current.message } : {}),
          ...(current.state === 'reconnect-needed' ? {} : this.sending(kind, key, credential, facts)),
        });
        continue;
      }
      if (conn?.enabled) {
        const missing = credential && !this.scopesFor(key, facts).has(SCOPE[kind]);
        rows.push({
          ...base,
          state: missing ? 'scope-missing' : 'connected',
          ...this.sending(kind, key, credential, facts),
        });
        continue;
      }
      if (!credential) {
        if (account && count > 0) rows.push({ ...base, state: 'disconnected-retained' });
        continue;
      }
      if (!this.scopesFor(key, facts).has(SCOPE[kind])) rows.push({ ...base, state: 'scope-missing' });
      else
        rows.push({ ...base, state: account ? 'paused' : 'available', ...this.sending(kind, key, credential, facts) });
    }
    return rows;
  }
}
