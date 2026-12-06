/**
 * Done marks (prioritized-attention-by-turn D6): owner of inbox_conversation_done (092). A mark covers an
 * account-scoped conversation's held messages up to `done_through`, the order value (m.timestamp) of the newest
 * message its row showed. Each write returns the value it replaced, so Undo sends that value back, and stores it with
 * its time in `previous_done_through` and `previous_updated_at` (098), so the done list can take back one Done
 * (add-inbox-priorities D8). A row means only
 * that the user chose Done: a reply sent in Brief writes inbox_conversation_answered (098) instead (D6). Marks stay
 * when an account is disconnected, as conversation overrides do.
 */
import type { Db } from '../index';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { requireSource } from '../../source/contract';
import { stmt } from '../statements';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE, inboxHeldWhere, isInboxSource } from './inboxMembership';
import { getSourceRecord } from '../source/sourceRecords';
import { accountKey, hasHeldConversationRow } from './attentionConversationRules';

const KEY_WHERE = 'source=? AND account_key=? AND identity_kind=? AND native_conversation_id=?';

/** Row `m`'s `column` in the keyed `table`, or NULL: the conversation identity as conversationAttentionSql matches it. */
function conversationMarkSql(source: InboxSource, table: string, column: string): string {
  const native = INBOX_NATIVE_COLUMN[source];
  return `(SELECT cd.${column} FROM ${table} cd JOIN source_accounts sa
    ON sa.id=m.account_id AND sa.source=cd.source AND sa.account_key=cd.account_key
    WHERE cd.source='${source}' AND cd.identity_kind=CASE WHEN nullif(m.${native},'') IS NULL THEN 'record' ELSE 'native' END
    AND cd.native_conversation_id=coalesce(nullif(m.${native},''),m.record_id))`;
}

/** Row `m`'s Done mark, or NULL. */
export function conversationDoneSql(source: InboxSource): string {
  return conversationMarkSql(source, 'inbox_conversation_done', 'done_through');
}

/** The time the user chose row `m`'s Done mark (`updated_at`), or NULL: the done counts compare it with reset_at (D8). */
export function conversationDoneAtSql(source: InboxSource): string {
  return conversationMarkSql(source, 'inbox_conversation_done', 'updated_at');
}

/** Row `m`'s reply mark from a reply sent in Brief (add-inbox-priorities D6), or NULL. */
export function conversationAnsweredSql(source: InboxSource): string {
  return conversationMarkSql(source, 'inbox_conversation_answered', 'answered_through');
}

const keyOf = (ref: InboxConversationRef, key: string) => [ref.source, key, ref.identity.kind, ref.identity.id];

interface DoneRow {
  done_through: number;
  updated_at: number;
  previous_done_through: number | null;
}

const readRow = (db: Db, ref: InboxConversationRef, key: string): DoneRow | undefined =>
  stmt(db, `SELECT done_through,updated_at,previous_done_through FROM inbox_conversation_done WHERE ${KEY_WHERE}`).get(
    ...keyOf(ref, key),
  ) as DoneRow | undefined;

const read = (db: Db, ref: InboxConversationRef, key: string): number | null =>
  readRow(db, ref, key)?.done_through ?? null;

export function conversationDoneThrough(db: Db, ref: InboxConversationRef): number | null {
  return read(db, ref, accountKey(db, ref));
}

/**
 * Sets (`through` a number) or clears (`null`) one conversation's mark and returns the value it replaced. A set stores
 * the replaced mark in `previous_done_through` and the time it was written in `previous_updated_at` (both NULL for a
 * first mark); a clear removes the row with them. The same value twice writes nothing, so the attention generation
 * moves only on a change.
 */
export function setConversationDone(
  db: Db,
  ref: InboxConversationRef,
  through: number | null,
  now: number,
): number | null {
  requireSource(through === null || Number.isSafeInteger(through), 'invalid-conversation-done');
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-attention-time');
  return db
    .transaction((): number | null => {
      const key = accountKey(db, ref);
      requireSource(hasHeldConversationRow(db, ref), 'attention-conversation-missing');
      const row = readRow(db, ref, key);
      const previous = row?.done_through ?? null;
      const parameters = keyOf(ref, key);
      if (through === null) {
        if (previous !== null) stmt(db, `DELETE FROM inbox_conversation_done WHERE ${KEY_WHERE}`).run(...parameters);
      } else if (previous !== through) {
        stmt(
          db,
          `INSERT INTO inbox_conversation_done
          (source,account_key,identity_kind,native_conversation_id,done_through,updated_at,
          previous_done_through,previous_updated_at) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(source,account_key,identity_kind,native_conversation_id)
          DO UPDATE SET done_through=excluded.done_through,updated_at=excluded.updated_at,
          previous_done_through=excluded.previous_done_through,previous_updated_at=excluded.previous_updated_at`,
        ).run(...parameters, through, now, previous, row?.updated_at ?? null);
      }
      return previous;
    })
    .immediate();
}

/**
 * Takes back the last Done of one conversation (add-inbox-priorities D8): writes `previous_done_through` and
 * `previous_updated_at` back into `done_through` and `updated_at` and forgets both, or removes the row when there is
 * no earlier mark. The earlier mark keeps its own time, so Done counts (`updated_at` against `reset_at`) see it as
 * they did before the Done that is taken back; `now` is not written. One level is kept, so messages that an earlier
 * Done covered stay covered. Returns the mark now in force, or null. No row writes nothing.
 */
export function undoConversationDone(db: Db, ref: InboxConversationRef, now: number): number | null {
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-attention-time');
  return db
    .transaction((): number | null => {
      const key = accountKey(db, ref);
      requireSource(hasHeldConversationRow(db, ref), 'attention-conversation-missing');
      const row = readRow(db, ref, key);
      if (!row) return null;
      const parameters = keyOf(ref, key);
      if (row.previous_done_through === null) {
        stmt(db, `DELETE FROM inbox_conversation_done WHERE ${KEY_WHERE}`).run(...parameters);
        return null;
      }
      // previous_updated_at is written with every previous_done_through; the coalesce only keeps updated_at NOT NULL.
      stmt(
        db,
        `UPDATE inbox_conversation_done SET done_through=previous_done_through,
        updated_at=coalesce(previous_updated_at,updated_at),previous_done_through=NULL,previous_updated_at=NULL
        WHERE ${KEY_WHERE}`,
      ).run(...parameters);
      return row.previous_done_through;
    })
    .immediate();
}

const readAnswered = (db: Db, ref: InboxConversationRef, key: string): number | null =>
  (
    stmt(db, `SELECT answered_through FROM inbox_conversation_answered WHERE ${KEY_WHERE}`).get(...keyOf(ref, key)) as
      { answered_through: number } | undefined
  )?.answered_through ?? null;

/**
 * A mail reply confirmed in Brief (D7): marks the parent's conversation answered through its newest held message, so
 * the conversation leaves Needs your attention before the next source check holds the sent message. The mark goes to
 * inbox_conversation_answered and never to the Done row (add-inbox-priorities D6). A later reply mark is kept.
 * `sentAt` (the attempt's dispatch time) caps the mark, so a late confirmation never covers a message that arrived
 * after the send. `accountId` (the attempt's account) must own the parent. Returns the marked account, or null when
 * nothing was written: the parent is not held, belongs to another account, or a reply mark already covers it.
 */
export function markConversationAnswered(
  db: Db,
  parentRecordId: string,
  now: number,
  options: { sentAt?: number; accountId?: string } = {},
): string | null {
  return db
    .transaction((): string | null => {
      const record = getSourceRecord(db, parentRecordId);
      if (!record || !isInboxSource(record.kind)) return null;
      if (options.accountId !== undefined && record.account_id !== options.accountId) return null;
      const source = record.kind,
        table = INBOX_TABLE[source],
        column = INBOX_NATIVE_COLUMN[source];
      const parent = stmt(
        db,
        `SELECT nullif(m.${column},'') native FROM ${table} m WHERE m.record_id=? AND ${inboxHeldWhere(source)}`,
      ).get(parentRecordId) as { native: string | null } | undefined;
      if (!parent) return null;
      const ref: InboxConversationRef = {
        source,
        accountId: record.account_id,
        identity: parent.native ? { kind: 'native', id: parent.native } : { kind: 'record', id: parentRecordId },
      };
      const newest = stmt(
        db,
        `SELECT max(m.timestamp) FROM ${table} m WHERE m.account_id=? AND ${
          parent.native ? `m.${column}=?` : 'm.record_id=?'
        } AND ${inboxHeldWhere(source)}`,
      )
        .pluck()
        .get(ref.accountId, ref.identity.id) as number | null;
      if (newest === null) return null;
      const through = options.sentAt === undefined ? newest : Math.min(newest, options.sentAt);
      const key = accountKey(db, ref);
      const previous = readAnswered(db, ref, key);
      if (previous !== null && previous >= through) return null;
      stmt(
        db,
        `INSERT INTO inbox_conversation_answered
        (source,account_key,identity_kind,native_conversation_id,answered_through,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(source,account_key,identity_kind,native_conversation_id)
        DO UPDATE SET answered_through=excluded.answered_through,updated_at=excluded.updated_at`,
      ).run(...keyOf(ref, key), through, now);
      return ref.accountId;
    })
    .immediate();
}
