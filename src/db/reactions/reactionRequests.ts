/**
 * The reaction request journal (add-emoji-reactions-and-picker D1): all SQL for `message_reaction_requests`.
 *
 * A row is one reaction that the user chose for a Slack or WhatsApp message. The states are `accepted` (durable, not
 * yet sent), `dispatching` (claimed by the writer), `unconfirmed` (Brief cannot know whether the source received it)
 * and `failed` (the source refused it, or Brief did not send it). A confirmed request is deleted: the source's own data
 * then holds the reaction. Unresolved means `accepted`, `dispatching` or `unconfirmed`. Nothing here sends anything.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { SLACK_CHAT, WHATSAPP_CHAT } from '../messageTables';
import type { ReactionReason } from '../../shared/web/messageReactions';

export type JournalState = 'accepted' | 'dispatching' | 'unconfirmed' | 'failed';
/**
 * The journal states that end a request. A confirmed request is deleted; every other state is unresolved (UNRESOLVED).
 * The live profile step of the personal test profiles reads this set.
 */
export const REACTION_REQUEST_FINAL_STATES: readonly JournalState[] = ['failed'];
export interface ReactionRequestRow {
  id: string;
  source: 'slack' | 'whatsapp';
  account_id: string;
  generation: number;
  record_id: string;
  /** The Slack name for Slack, the character for a standard WhatsApp emoji. */
  emoji: string;
  action: 'add' | 'remove';
  authorization_id: string;
  request_digest: string;
  state: JournalState;
  reason: ReactionReason | null;
  created_at: number;
  updated_at: number;
}
export type ReactionRequestInput = Omit<ReactionRequestRow, 'state' | 'reason' | 'updated_at'>;

const UNRESOLVED = "('accepted','dispatching','unconfirmed')";

/**
 * Each reactable source's message table and deletion mark, as the chat reads use them. They come from the leaf module
 * `messageTables`: this journal imports no chat or Contact module, so it loads in any import order.
 */
const MESSAGE_MARKS = { slack: SLACK_CHAT, whatsapp: WHATSAPP_CHAT } as const;

/**
 * The account, source and account generation of a record, and whether Brief still holds it live: a live record with
 * its message row, and without its source's deletion mark (a WhatsApp message deleted at the source).
 */
export interface ReactionTarget {
  recordId: string;
  accountId: string;
  source: string;
  generation: number;
  live: boolean;
}
export function reactionTarget(db: Db, recordId: string): ReactionTarget | null {
  const row = stmt(
    db,
    `SELECT r.id recordId,r.account_id accountId,a.source,c.generation,r.state='live' live FROM source_records r
      JOIN source_accounts a ON a.id=r.account_id JOIN source_connections c ON c.account_id=r.account_id WHERE r.id=?`,
  ).get(recordId) as (Omit<ReactionTarget, 'live'> & { live: number }) | undefined;
  if (!row) return null;
  const marks = row.source === 'slack' || row.source === 'whatsapp' ? MESSAGE_MARKS[row.source] : null;
  const deleted = marks
    ? (stmt(db, `SELECT (${marks.deleted}) FROM ${marks.table} m WHERE m.record_id=?`).pluck().get(recordId) as
        number | undefined)
    : 0;
  return { ...row, live: row.live === 1 && deleted === 0 };
}

export function reactionRequest(db: Db, id: string): ReactionRequestRow | null {
  return (stmt(db, 'SELECT * FROM message_reaction_requests WHERE id=?').get(id) as ReactionRequestRow) ?? null;
}

/**
 * Accepts one request in one transaction. A repeated `id` returns the stored row with `created: false`. An unresolved
 * request for the same record and emoji refuses the new one; with `onePerRecord` (WhatsApp: one own reaction per
 * message) any unresolved request of the record refuses it. A failed row for the same record and emoji only carries
 * a reason: the new request deletes it.
 */
export function acceptReactionRequest(
  db: Db,
  input: ReactionRequestInput,
  options: { onePerRecord?: boolean } = {},
): { row: ReactionRequestRow; created: boolean } | { refused: 'pending-exists' } {
  return db
    .transaction(() => {
      const existing = reactionRequest(db, input.id);
      if (existing) return { row: existing, created: false };
      const pending = options.onePerRecord
        ? stmt(db, `SELECT 1 FROM message_reaction_requests WHERE record_id=? AND state IN ${UNRESOLVED} LIMIT 1`).get(
            input.record_id,
          )
        : stmt(
            db,
            `SELECT 1 FROM message_reaction_requests WHERE record_id=? AND emoji=? AND state IN ${UNRESOLVED} LIMIT 1`,
          ).get(input.record_id, input.emoji);
      if (pending) return { refused: 'pending-exists' as const };
      stmt(db, "DELETE FROM message_reaction_requests WHERE record_id=? AND emoji=? AND state='failed'").run(
        input.record_id,
        input.emoji,
      );
      stmt(
        db,
        `INSERT INTO message_reaction_requests(id,source,account_id,generation,record_id,emoji,action,authorization_id,
          request_digest,state,reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'accepted',NULL,?,?)`,
      ).run(
        input.id,
        input.source,
        input.account_id,
        input.generation,
        input.record_id,
        input.emoji,
        input.action,
        input.authorization_id,
        input.request_digest,
        input.created_at,
        input.created_at,
      );
      return { row: reactionRequest(db, input.id)!, created: true };
    })
    .immediate();
}

/**
 * The writer's claim before it dispatches: an `accepted` row of the same account generation becomes `dispatching`.
 * Any other row returns null and is not sent.
 */
export function claimReactionRequest(
  db: Db,
  id: string,
  generation: number,
  now: number = Date.now(),
): ReactionRequestRow | null {
  return db
    .transaction(() => {
      const changed = stmt(
        db,
        "UPDATE message_reaction_requests SET state='dispatching',updated_at=? WHERE id=? AND state='accepted' AND generation=?",
      ).run(now, id, generation).changes;
      return changed ? reactionRequest(db, id) : null;
    })
    .immediate();
}

/**
 * The outcome of an unresolved request. `confirmed` deletes the row: the stored source data now holds the result.
 * `unconfirmed` and `failed` change only an unresolved row, so a failed row stays as the user last saw it.
 */
export function settleReactionRequest(
  db: Db,
  id: string,
  outcome: 'confirmed' | 'unconfirmed' | { failed: ReactionReason },
  now: number = Date.now(),
): void {
  if (outcome === 'confirmed') {
    stmt(db, 'DELETE FROM message_reaction_requests WHERE id=?').run(id);
    return;
  }
  const [state, reason] = outcome === 'unconfirmed' ? ['unconfirmed', null] : ['failed', outcome.failed];
  stmt(
    db,
    `UPDATE message_reaction_requests SET state=?,reason=?,updated_at=? WHERE id=? AND state IN ${UNRESOLVED}`,
  ).run(state, reason, now, id);
}

/** Dismiss deletes a failed or unconfirmed row and sends nothing. An accepted or dispatching row stays. */
export function dismissReactionRequest(db: Db, id: string): boolean {
  return (
    stmt(db, "DELETE FROM message_reaction_requests WHERE id=? AND state IN ('failed','unconfirmed')").run(id).changes >
    0
  );
}

/** Every request of these records, oldest first, by record. */
export function reactionRequestsFor(db: Db, recordIds: readonly string[]): Map<string, ReactionRequestRow[]> {
  const out = new Map<string, ReactionRequestRow[]>();
  if (!recordIds.length) return out;
  const rows = stmt(
    db,
    `SELECT r.* FROM message_reaction_requests r WHERE r.record_id IN (SELECT value FROM json_each(?))
      ORDER BY r.record_id,r.created_at,r.id`,
  ).all(JSON.stringify(recordIds)) as ReactionRequestRow[];
  for (const row of rows) {
    const held = out.get(row.record_id);
    if (held) held.push(row);
    else out.set(row.record_id, [row]);
  }
  return out;
}

/** The unresolved requests of a source, or of one account of it, oldest first: recovery reads these. */
export function unresolvedReactionRequests(
  db: Db,
  source: 'slack' | 'whatsapp',
  accountId?: string,
): ReactionRequestRow[] {
  return accountId === undefined
    ? (stmt(
        db,
        `SELECT * FROM message_reaction_requests WHERE source=? AND state IN ${UNRESOLVED} ORDER BY created_at,id`,
      ).all(source) as ReactionRequestRow[])
    : (stmt(
        db,
        `SELECT * FROM message_reaction_requests WHERE source=? AND account_id=? AND state IN ${UNRESOLVED} ORDER BY created_at,id`,
      ).all(source, accountId) as ReactionRequestRow[]);
}

/** Every request of a record, whatever its state. Delete from Brief calls this where it removes the record's stars. */
export function deleteReactionRequestsOfRecord(db: Db, recordId: string): void {
  stmt(db, 'DELETE FROM message_reaction_requests WHERE record_id=?').run(recordId);
}

/** Every request of an account, whatever its state. The account's data removal calls this. */
export function deleteReactionRequestsOfAccount(db: Db, accountId: string): void {
  stmt(db, 'DELETE FROM message_reaction_requests WHERE account_id=?').run(accountId);
}
