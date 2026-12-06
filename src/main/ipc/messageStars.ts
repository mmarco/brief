/**
 * Exact-message stars' main effects (complete-uat-ws03-chat-threads-stars D5): Star, Unstar and Retry of one held
 * mail or chat message. Each commits the user's choice in one small transaction through writeWithoutHolding, reads the
 * new state back in it (an atomic mutation readback), announces the Inbox `stars` change and hands a dispatchable
 * (`saving`) choice to MessageStarSync. The states and Starred's message pages are reader forwards in the contract.
 * Nothing here reaches a provider.
 */
import type { Db } from '../../db/index';
import { readErrorCode } from '../workers/reader-protocol';
import type { DomainHandlers } from './registry';
import { writeWithoutHolding } from '../../db/writeRetry';
import { requireSource, type SourceKind } from '../../source/contract';
import { messageStarStates, retryMessageStar, setMessageStar, starTargetOf } from '../../db/stars/messageStars';
import { STAR_CAPABILITY, type StarCapability } from '../../shared/web/messageStarCapability';
import {
  isStarSource,
  type MessageStarState,
  type StarSync,
  type StarSyncConsentResult,
} from '../../shared/web/messageStars';
import { getSourceAccount } from '../../db/source/sourceAccounts';
import type { MessageStarSync } from '../stars/messageStarSync';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type MessageStarsRequest = keyof ReturnType<typeof createMessageStarsIpc>;
export interface MessageStarsIpcDeps {
  db: () => Db | null | undefined;
  sync: Pick<MessageStarSync, 'enqueue' | 'granted'>;
  /** The Inbox `stars` change for these accounts (the shared Inbox announcer). */
  announce: (accountIds: string[]) => void;
  /**
   * Allow star sync: the account's provider consent for star writes (main's Google consent for `gmail.modify`). Asked
   * only for a native source; resolves with whether the account now allows star sync.
   */
  allowStarSync: (accountId: string, source: SourceKind) => Promise<StarSyncConsentResult>;
  /** Each source's capability; STAR_CAPABILITY unless a test injects one. */
  capability?: (source: SourceKind) => StarCapability;
  now?: () => number;
}

export function createMessageStarsIpc(deps: MessageStarsIpcDeps) {
  const now = deps.now ?? Date.now;
  const capability =
    deps.capability ?? ((source: SourceKind) => (isStarSource(source) ? STAR_CAPABILITY[source] : 'local'));
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('inbox-unavailable');
    return db;
  };
  /** Every failure reaches the window as a code (readErrorCode), never a message that could carry record text. */
  const safe = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw new Error(readErrorCode(error));
    }
  };
  /**
   * One committed choice. The record's account, source, capability and grant are read BEFORE the write transaction:
   * the grant can read a token file and decrypt it (Gmail), which must never run while main holds the write lock.
   * MessageStarSync asks the grant again before it dispatches, so a grant changed in between is harmless. `write` runs
   * inside writeWithoutHolding's transaction and returns the row's new sync state (null when nothing changed); the
   * state is read back in the same transaction.
   */
  const commit = async (
    recordId: string,
    write: (db: Db, native: boolean, granted: boolean) => { sync: StarSync } | null,
  ): Promise<MessageStarState> => {
    const db = need();
    const target = starTargetOf(db, recordId);
    requireSource(target, 'message-star-target-missing');
    const native = capability(target.source) === 'native';
    const granted = native && deps.sync.granted(target.accountId, target.source);
    const { state, sync } = await writeWithoutHolding(db, () => {
      // The write re-reads its target in this transaction and refuses one gone meanwhile.
      const result = write(db, native, granted);
      return { state: messageStarStates(db, [recordId])[0]!, sync: result?.sync ?? null };
    });
    const accountId = target.accountId;
    if (sync !== null) {
      deps.announce([accountId]);
      if (sync === 'saving') deps.sync.enqueue(recordId);
    }
    return state;
  };
  return {
    setMessageStar: (_e, recordId, starred) =>
      safe(() =>
        commit(recordId, (db, native, granted) => setMessageStar(db, recordId, starred, native, now(), granted)),
      ),
    // Only a Not synced choice is sent again, once; any other state is returned as it is.
    retryMessageStar: (_e, recordId) =>
      safe(() => commit(recordId, (db, native, granted) => retryMessageStar(db, recordId, native, now(), granted))),
    // Allow star sync, from a Not synced star (its record) or Settings (its account). Writes no star and sends
    // nothing; Retry sends the star afterwards. An Only in Brief source has nothing to allow.
    allowStarSync: (_e, target) =>
      safe(async (): Promise<StarSyncConsentResult> => {
        const db = need();
        let account: { accountId: string; source: SourceKind };
        if ('recordId' in target) {
          const star = starTargetOf(db, target.recordId);
          requireSource(star, 'message-star-target-missing');
          account = { accountId: star.accountId, source: star.source };
        } else account = { accountId: target.accountId, source: getSourceAccount(db, target.accountId).source };
        if (capability(account.source) !== 'native') return { allowed: false };
        return deps.allowStarSync(account.accountId, account.source);
      }),
  } satisfies DomainHandlers;
}
