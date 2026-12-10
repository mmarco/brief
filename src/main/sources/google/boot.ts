import { googleAccountKeys, googleSourceAccounts, type GoogleSource } from '../../../db/google/googleAccounts.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { slot } from './model.js';
import type { SourceContext } from '../context.js';
import type { SourceAccount } from '../../../db/source/sourceAccounts.js';
import type { RunAccount } from './model.js';
import type { ConnectorState } from '../../../shared/web/types.js';

export interface GoogleBootHost {
  ctx: SourceContext;
  start(kind: GoogleSource, account: RunAccount): Promise<void>;
  runAccount(account: SourceAccount): RunAccount;
  settleRow(kind: GoogleSource): ConnectorState;
}

/**
 * Boot resume: each enabled account starts a run. A run reads the account's browser state and runs only a connected
 * account (add-browser-session-sources tasks 4.5, 6.1 to 6.3).
 */
export class GoogleBoot {
  constructor(private readonly shared: GoogleBootHost) {}

  async resume(kind: GoogleSource): Promise<void> {
    const db = this.shared.ctx.db;
    if (!db) return;
    const runsStarted: Array<Promise<void>> = [];
    for (const key of googleAccountKeys(db)) {
      const account = googleSourceAccounts(db, key)[kind];
      if (!account || getSourceConnection(db, account.id).enabled !== 1) continue;
      if (!this.shared.ctx.runs.controller(slot(kind, account.id)))
        runsStarted.push(this.shared.start(kind, this.shared.runAccount(account)));
    }
    this.shared.settleRow(kind);
    await Promise.all(runsStarted);
  }
}
