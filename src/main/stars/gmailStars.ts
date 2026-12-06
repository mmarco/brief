/**
 * Gmail's part of exact-message star sync (complete-uat-ws03-chat-threads-stars D5, D7): the account's star-sync grant
 * and the StarWriter MessageStarSync calls for a Gmail star. A Gmail source account belongs to its Google account (the
 * key); the grant is that credential's `gmail` read scope plus `gmailModify`, and each write builds a GogStarWriter
 * over that credential (src/main/sources/google/group.ts `buildGmailStarWriter`), only for the user's Star, Unstar or
 * Retry. Nothing here reads a message or schedules a write.
 */
import type { Db } from '../../db/index';
import { googleKeyOfAccount } from '../../db/google/googleAccounts';
import type { GoogleScopeName } from '../../connectors/gmail/auth';
import type { GmailStarTarget, GmailStarResult } from '../../connectors/gmail/gog-star-writer';
import type { StarWriter } from './messageStarSync';

export interface GmailStarDeps {
  db: () => Db | undefined;
  /** The scopes the Google account's stored credential holds (googleConnection().granted). */
  granted: (key: string) => ReadonlySet<GoogleScopeName>;
  /** One star writer over the Google account's credential; throws when it holds none (`reconnect-needed`). */
  writer: (
    key: string,
    signal: AbortSignal,
  ) => { write(target: GmailStarTarget, starred: boolean, signal: AbortSignal): Promise<GmailStarResult> };
}

function keyOf(deps: GmailStarDeps, accountId: string): string | null {
  const db = deps.db();
  return db ? googleKeyOfAccount(db, accountId) : null;
}

/** Whether the Gmail account allows star sync: its credential reads Gmail and holds `gmail.modify`. */
export function gmailStarSyncGranted(deps: GmailStarDeps, accountId: string): boolean {
  const key = keyOf(deps, accountId);
  if (key === null) return false;
  const granted = deps.granted(key);
  return granted.has('gmail') && granted.has('gmailModify');
}

/** The Gmail StarWriter: the account's own credential, one STARRED write; a missing credential is `consent`. */
export function gmailStarWriter(deps: GmailStarDeps): StarWriter {
  return {
    write: async (target, starred, signal) => {
      const key = keyOf(deps, target.accountId);
      if (key === null) return { ok: false, failure: 'refused' };
      let writer: ReturnType<GmailStarDeps['writer']>;
      try {
        writer = deps.writer(key, signal);
      } catch {
        // No stored credential (Disconnect or a revoked grant removed it), or no OAuth client: Allow star sync again.
        return { ok: false, failure: 'consent' };
      }
      return writer.write(target, starred, signal);
    },
  };
}
