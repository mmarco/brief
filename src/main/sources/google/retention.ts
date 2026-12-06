import { getSourceAccount } from '../../../db/source/sourceAccounts.js';
import type { GoogleSource } from '../../../db/google/googleAccounts.js';
import { forgetGmailWindow } from '../../../connectors/gmail/config.js';
import { releaseGoogleCredential } from '../../sourceRetention.js';
import { connectorStateDir } from '../../env.js';
import { settleBounded } from '../context.js';
import type { SourceRetentionParts } from '../module.js';
import { gmailFixtureMode, googleConnection } from './group.js';
import { filesSlot, slot } from './model.js';
import type { SourceContext } from '../context.js';

export interface GoogleRetentionHost {
  ctx: SourceContext;
  clearLive(kind: GoogleSource, key: string): void;
  clearAccount(key: string): void;
}

/** Disconnect quiesces only the selected source account; group release uses every member's account key. */
export class GoogleRetention {
  constructor(private readonly shared: GoogleRetentionHost) {}

  quiesce(kind: GoogleSource): (accountId?: string) => Promise<void> {
    return async (accountId?: string): Promise<void> => {
      const ctx = this.shared.ctx;
      const keys =
        accountId === undefined
          ? ctx.runs.keys(`${kind}:`)
          : [slot(kind, accountId), ...(kind === 'gmail' ? [filesSlot(accountId)] : [])];
      for (const key of keys) ctx.runs.abort(key);
      for (const key of keys) await settleBounded(ctx.runs.running(key));
      if (accountId !== undefined && ctx.db) {
        const key = getSourceAccount(ctx.db, accountId).account_key;
        this.shared.clearLive(kind, key);
      }
    };
  }

  linkOnly(kind: 'google-calendar' | 'google-contacts' | 'google-drive'): SourceRetentionParts {
    return {
      quiesce: this.quiesce(kind),
      release() {
        /* Each Google account's credential is released with its Gmail member. */
      },
      async cleanupFiles() {
        /* Nothing stored locally. */
      },
    };
  }

  releaseGmail(mode: 'keep' | 'delete', accountKeys: readonly string[]): void {
    const db = this.shared.ctx.db;
    if (!db) return;
    const stateDir = connectorStateDir();
    for (const key of accountKeys) {
      // A group Disconnect disabled siblings first; a single-source deletion
      // retains the credential while an enabled sibling still needs it.
      if (releaseGoogleCredential(db, googleConnection(), key, !!gmailFixtureMode())) this.shared.clearAccount(key);
      if (mode === 'delete') forgetGmailWindow(stateDir, key);
    }
  }
}
