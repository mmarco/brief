/**
 * Gmail's part of exact-message star sync (complete-uat-ws03-chat-threads-stars D5, D7): whether a Gmail account
 * allows star sync, and the StarWriter MessageStarSync calls for a Gmail star. A Gmail source account belongs to its
 * Google account (the key). Each write builds the account's browser star writer
 * (src/main/sources/google/browserGmail.ts `buildGmailStarWriter`), only for the user's Star, Unstar or Retry. Nothing
 * here reads a message or schedules a write.
 */
import type { Db } from '../../db/index';
import { googleKeyOfAccount } from '../../db/google/googleAccounts';
import type { GmailStarTarget, GmailStarResult } from '../../connectors/gmail/browser/starWriter';
import type { StarWriter } from './messageStarSync';

export interface GmailStarDeps {
  db: () => Db | undefined;
  /** One star writer for the Google account; throws when main has no browser session (`reconnect-needed`). */
  writer: (
    key: string,
    signal: AbortSignal,
  ) => { write(target: GmailStarTarget, starred: boolean, signal: AbortSignal): Promise<GmailStarResult> };
}

function keyOf(deps: GmailStarDeps, accountId: string): string | null {
  const db = deps.db();
  return db ? googleKeyOfAccount(db, accountId) : null;
}

/**
 * Whether the Gmail account allows star sync: every held Gmail account does (message-stars delta). The writer refuses
 * an account that needs sign-in.
 */
export function gmailStarSyncGranted(deps: GmailStarDeps, accountId: string): boolean {
  return keyOf(deps, accountId) !== null;
}

/** The Gmail StarWriter: one STARRED write in the account's page; no browser session is `consent`. */
export function gmailStarWriter(deps: GmailStarDeps): StarWriter {
  return {
    write: async (target, starred, signal) => {
      const key = keyOf(deps, target.accountId);
      if (key === null) return { ok: false, failure: 'refused' };
      let writer: ReturnType<GmailStarDeps['writer']>;
      try {
        writer = deps.writer(key, signal);
      } catch {
        // No browser session in main: Reconnect.
        return { ok: false, failure: 'consent' };
      }
      return writer.write(target, starred, signal);
    },
  };
}
