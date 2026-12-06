/**
 * Exact-message stars' record and account lifecycle (complete-uat-ws03-chat-threads-stars D6, D9): the writes the
 * record and account lifecycle owners and the provider repositories' observations call. Part of the one owner of `message_stars` (re-exported by messageStars.ts); a leaf
 * module, so sourceLifecycle.ts, sourceRecordPurge.ts and inboxRetention.ts reach it without the Inbox rules
 * messageStars.ts reads.
 */
import type { Db } from '../index';
import { stmt } from '../statements';

/**
 * Delete from Brief (D9): the record's message star and any record-keyed Brief mail star (a threadless message's
 * conversation star, inbox_mail_stars' `record` identity), in the acceptance transaction; no provider write.
 */
export function removeRecordStars(db: Db, recordId: string): void {
  stmt(db, 'DELETE FROM message_stars WHERE record_id=?').run(recordId);
  stmt(db, "DELETE FROM inbox_mail_stars WHERE identity_kind='record' AND identity_id=?").run(recordId);
}

/**
 * A provider check observed the message's own star (D6), in the backfill worker's ingestion transaction (the Gmail
 * and Outlook repositories call it with the check's start time): a row `saving` or `not-synced` keeps the local
 * choice; a `synced` row is ignored when the check started at or before its confirmation (a stale check) and is
 * deleted when the check started after it, so the provider is the truth again, even when it differs. A `local` row
 * (Only in Brief, retained) is never touched. Here, in the leaf, so a source repository reaches it without the Inbox
 * rules messageStars.ts reads.
 */
export function observeProviderStar(db: Db, recordId: string, _providerStarred: boolean, checkStartedAt: number): void {
  observeMessageSighting(db, recordId, checkStartedAt);
}

/**
 * A provider check saw the message again with a payload identical to the stored one (sourceIngestion's unchanged
 * sighting): the same observation as `observeProviderStar`, since the stored payload already holds the provider's star
 * (a star unstarred at the provider before any check saw Brief's star comes back unchanged). One primary-key DELETE,
 * a no-op for every record without a `synced` row, so it is safe for every source's sighting.
 */
export function observeMessageSighting(db: Db, recordId: string, checkStartedAt: number): void {
  stmt(
    db,
    "DELETE FROM message_stars WHERE record_id=? AND sync='synced' AND confirmed_at IS NOT NULL AND ?>confirmed_at",
  ).run(recordId, checkStartedAt);
}

/** Account Delete (D9): every message star of the account (the account's foreign key cascades them too). */
export function removeAccountStars(db: Db, accountId: string): number {
  return stmt(db, 'DELETE FROM message_stars WHERE account_id=?').run(accountId).changes;
}

/**
 * Deleted at source (D9): the star stays, Only in Brief; a write still `saving` ends `not-synced`/`gone` (the
 * message is no longer at the provider). Idempotent.
 */
export function retainedStarToLocal(db: Db, recordId: string, now: number): void {
  stmt(
    db,
    `UPDATE message_stars SET sync=CASE WHEN sync='saving' THEN 'not-synced' ELSE 'local' END,
       failure=CASE WHEN sync='saving' THEN 'gone' ELSE NULL END,updated_at=?
     WHERE record_id=? AND sync<>'local' AND NOT (sync='not-synced' AND failure='gone')`,
  ).run(now, recordId);
}
