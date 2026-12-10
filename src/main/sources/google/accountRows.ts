import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { accountImporting } from '../../../db/source/accountImporting.js';
import { liveSourceRecordCount } from '../../../db/source/sourceRecords.js';
import {
  GOOGLE_SOURCES,
  googleAccountKeys,
  googleSourceAccounts,
  type GoogleSource,
} from '../../../db/google/googleAccounts.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceContext } from '../context.js';
import { liveKey, type Live } from './model.js';
import { gmailBrowserState } from './browserGmail.js';
import { browserAccountStatus } from '../../browser-session/accountStatus.js';
import { accountRowFailure } from '../../../db/source/sourceSyncStatus.js';
import { SOURCE_DESCRIPTORS } from '../../../shared/web/sourceDescriptors.js';
import { failureProviderName, failureText } from '../../../shared/web/sourceFailureCopy.js';

type AccountRow = NonNullable<ConnectorState['accounts']>[number];

/**
 * The row text of the recorded failure of a run, from the 1 catalog of failure texts (D11). Never the error's own text.
 * An item code that stopped a run reads as a stopped import (review M6).
 */
export function googleFailureMessage(kind: GoogleSource, code: string): string {
  return failureText(code, {
    provider: failureProviderName(kind),
    source: SOURCE_DESCRIPTORS[kind].displayName,
    run: true,
  });
}

/** Per-account Settings rows and the live state that cannot come from the database. */
export class GoogleAccountRows {
  private readonly live = new Map<string, Live>();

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

  /** One row for each held Google account with an account of this source, enabled or holding records. */
  accountRows(kind: GoogleSource, facts?: SourceStatusFacts): AccountRow[] {
    const db = this.ctx.db;
    if (!db) return [];
    const rows: AccountRow[] = [];
    for (const key of googleAccountKeys(db)) {
      const account = googleSourceAccounts(db, key)[kind];
      if (!account) continue;
      const conn = getSourceConnection(db, account.id);
      const count = facts ? statusRecordCount(facts, account.id, true) : this.liveRecords(account.id);
      const current = this.live.get(liveKey(kind, key));
      const base = { id: account.id, key, label: key, count };
      if (conn.phase === 'deleting') {
        rows.push({ ...base, state: 'cleanup-pending' });
        continue;
      }
      if (current && (current.state !== 'importing' || conn.enabled)) {
        rows.push({ ...base, state: current.state, ...(current.message ? { message: current.message } : {}) });
        continue;
      }
      if (conn.enabled) {
        // The account's browser state is its row state (add-browser-session-sources D7, task 4.5). A connected account
        // whose first walk is still open reads `importing`, between runs too, from the same durable fact as Settings'
        // import entry, as Outlook, Slack and WhatsApp rows do.
        const state = browserAccountStatus(gmailBrowserState(db, key) ?? 'sign-in-again', null).state;
        // Each Google app's row reads its failure from the sync status (make-source-imports-resilient 4.4, 5.4, 6.3,
        // 7.5, D10). Its live state is the running state only.
        const failure = state === 'connected' ? accountRowFailure(db, account.id) : null;
        if (failure !== null) {
          rows.push({ ...base, state: 'interrupted', message: googleFailureMessage(kind, failure) });
          continue;
        }
        rows.push({
          ...base,
          state: state === 'connected' && accountImporting(db, kind, account.id) ? 'importing' : state,
        });
        continue;
      }
      if (count > 0) rows.push({ ...base, state: 'disconnected-retained' });
    }
    return rows;
  }
}
