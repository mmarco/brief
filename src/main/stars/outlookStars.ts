/**
 * Outlook's part of exact-message star sync (complete-uat-ws03-chat-threads-stars D5, D7): the account's star-sync grant
 * and the StarWriter MessageStarSync calls for an Outlook star. An Outlook source account belongs to its Microsoft
 * account (the key). One Microsoft sign-in gives reads and writes (add-browser-session-sources task 7.6), so a held
 * account allows star sync, and each write runs in the account's Outlook page, only for the user's Star, Unstar or
 * Retry. Nothing here reads a message or schedules a write.
 */
import type { Db } from '../../db/index';
import { microsoftAccount, microsoftKeyOfAccount, type MicrosoftAccount } from '../../db/microsoft/microsoftAccounts';
import type { OutlookStarResult, OutlookStarTarget } from '../../connectors/outlook-mail/types';
import type { StarWriter } from './messageStarSync';

export interface OutlookStarDeps {
  db: () => Db | undefined;
  /** One star writer in the account's Outlook page; it refuses an account that needs sign-in. */
  writer: (
    account: MicrosoftAccount,
    signal: AbortSignal,
  ) => { write(target: OutlookStarTarget, starred: boolean, signal: AbortSignal): Promise<OutlookStarResult> };
}

function accountOf(deps: OutlookStarDeps, accountId: string): MicrosoftAccount | null {
  const db = deps.db();
  if (!db) return null;
  const key = microsoftKeyOfAccount(db, accountId);
  return key === null ? null : microsoftAccount(db, key);
}

/** Whether the Outlook account allows star sync: its Microsoft account is held (message-stars delta). */
export function outlookStarSyncGranted(deps: OutlookStarDeps, accountId: string): boolean {
  return accountOf(deps, accountId) !== null;
}

/** The Outlook StarWriter: one flag write in the account's page; a writer that cannot be built is `consent`. */
export function outlookStarWriter(deps: OutlookStarDeps): StarWriter {
  return {
    write: async (target, starred, signal) => {
      const account = accountOf(deps, target.accountId);
      if (!account) return { ok: false, failure: 'refused' };
      let writer: ReturnType<OutlookStarDeps['writer']>;
      try {
        writer = deps.writer(account, signal);
      } catch {
        // No browser session for the account: it signs in again.
        return { ok: false, failure: 'consent' };
      }
      return writer.write(target, starred, signal);
    },
  };
}
