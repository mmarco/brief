import { googleAccountKeys, googleSourceAccounts, type GoogleSource } from '../../../db/google/googleAccounts.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { hasGoogleScope } from '../../../connectors/gmail/auth.js';
import { readGmailConfig, writeGmailWindow } from '../../../connectors/gmail/config.js';
import { googleCalendarBootPlan } from '../../bootConnectors.js';
import { adoptLegacyGoogleCredential } from '../../google/googleCredentialAdoption.js';
import { connectorStateDir } from '../../env.js';
import { googleConnection } from './group.js';
import { GOOGLE_ACCOUNT_NEEDS_RECONNECT } from './status.js';
import { SCOPE, slot } from './model.js';
import type { SourceContext } from '../context.js';
import type { SourceAccount } from '../../../db/source/sourceAccounts.js';
import type { Live, RunAccount } from './model.js';
import type { ConnectorState } from '../../../shared/web/types.js';

export interface GoogleBootHost {
  ctx: SourceContext;
  mark(kind: GoogleSource, key: string, next: Live | null): void;
  start(kind: GoogleSource, account: RunAccount): Promise<void>;
  runAccount(account: SourceAccount): RunAccount;
  settleRow(kind: GoogleSource): ConnectorState;
}

/** Adoption and boot resume share the same account catalog and credential fence. */
export class GoogleBoot {
  private adopted = false;

  constructor(private readonly shared: GoogleBootHost) {}

  ensureAdopted(): void {
    const db = this.shared.ctx.db;
    if (this.adopted || !db) return;
    this.adopted = true;
    const stateDir = connectorStateDir();
    adoptLegacyGoogleCredential(db, googleConnection(), (key) => {
      // The upgraded account keeps the window it had.
      if (!(key in readGmailConfig(stateDir).accounts))
        writeGmailWindow(stateDir, readGmailConfig(stateDir).backfillDays, key);
    });
  }

  async resume(kind: GoogleSource): Promise<void> {
    const db = this.shared.ctx.db;
    if (!db) return;
    this.ensureAdopted();
    const connection = googleConnection();
    const runsStarted: Array<Promise<void>> = [];
    for (const key of googleAccountKeys(db)) {
      const account = googleSourceAccounts(db, key)[kind];
      if (!account || getSourceConnection(db, account.id).enabled !== 1) continue;
      // Check the file before decrypting: safeStorage can prompt after a re-sign.
      const tokens = connection.exists(key) ? connection.load(key) : null;
      if (kind === 'google-calendar') {
        const plan = googleCalendarBootPlan({
          credential: tokens !== null,
          calendarScope: tokens !== null && hasGoogleScope(tokens, 'calendar'),
          calendarEnabled: true,
        });
        if (plan !== 'resume') {
          if (!tokens)
            this.shared.mark(kind, key, { state: 'reconnect-needed', message: GOOGLE_ACCOUNT_NEEDS_RECONNECT });
          continue;
        }
      } else if (!tokens) {
        this.shared.mark(kind, key, { state: 'reconnect-needed', message: GOOGLE_ACCOUNT_NEEDS_RECONNECT });
        continue;
      } else if (!hasGoogleScope(tokens, SCOPE[kind])) continue;
      if (this.shared.ctx.runs.controller(slot(kind, account.id))) continue;
      console.log(`[${kind}] resuming an enabled account`);
      runsStarted.push(this.shared.start(kind, this.shared.runAccount(account)));
    }
    this.shared.settleRow(kind);
    await Promise.all(runsStarted);
  }
}
