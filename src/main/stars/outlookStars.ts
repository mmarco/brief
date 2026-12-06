/**
 * Outlook's part of exact-message star sync (complete-uat-ws03-chat-threads-stars D5, D7): the account's star-sync grant
 * and the StarWriter MessageStarSync calls for an Outlook star. An Outlook source account belongs to its Microsoft
 * account (the key); the grant is that account's held credential with star sync or compose allowed
 * (src/main/microsoft/starWriteConsent.ts), and each write builds a GraphStarWriter over a star-write token of that
 * credential (src/main/sources/microsoft/connection.ts `buildOutlookStarWriter`), only for the user's Star, Unstar or
 * Retry. Nothing here reads a message or schedules a write.
 */
import type { Db } from '../../db/index';
import { microsoftAccount, microsoftKeyOfAccount, type MicrosoftAccount } from '../../db/microsoft/microsoftAccounts';
import type { OutlookStarResult, OutlookStarTarget } from '../../connectors/outlook-mail/graph-star-writer';
import type { StarFailure } from '../../shared/web/messageStars';
import { MicrosoftAuthError } from '../microsoft/authPort';
import { isKnownRefusal } from '../microsoft/consentState';
import { MicrosoftEncryptionUnavailableError, MicrosoftSignInCancelledError } from '../microsoft/microsoftConnection';
import type { StarWriter } from './messageStarSync';

export interface OutlookStarDeps {
  db: () => Db | undefined;
  /** Whether the Microsoft account allows star sync now (starWriteConsent's `starSyncGranted`). */
  granted: (key: string) => boolean;
  /** One star writer over the Microsoft account's credential; throws when it cannot be built. */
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

/** Whether the Outlook account allows star sync: its Microsoft credential is held and allows Mail.ReadWrite. */
export function outlookStarSyncGranted(deps: OutlookStarDeps, accountId: string): boolean {
  const account = accountOf(deps, accountId);
  return account !== null && deps.granted(account.key);
}

/** The Outlook StarWriter: the account's own credential, one flag write; a missing credential is `consent`. */
export function outlookStarWriter(deps: OutlookStarDeps): StarWriter {
  return {
    write: async (target, starred, signal) => {
      const account = accountOf(deps, target.accountId);
      if (!account) return { ok: false, failure: 'refused' };
      let writer: ReturnType<OutlookStarDeps['writer']>;
      try {
        writer = deps.writer(account, signal);
      } catch {
        // No client or credential (Disconnect forgot it): Allow star sync again.
        return { ok: false, failure: 'consent' };
      }
      return writer.write(target, starred, signal);
    },
  };
}

/**
 * The failure a star write's token stands for when it cannot be had: Microsoft refused it, the grant is missing, the
 * credential is gone or cannot be decrypted (`consent`, Allow star sync again); anything else, such as a lost network
 * or a server error, is `network`.
 */
export function outlookStarTokenFailure(error: unknown): StarFailure {
  if (error instanceof MicrosoftSignInCancelledError || error instanceof MicrosoftEncryptionUnavailableError)
    return 'consent';
  if (error instanceof MicrosoftAuthError && (isKnownRefusal(error) || error.code === 'AADSTS65001')) return 'consent';
  return 'network';
}
