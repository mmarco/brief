/**
 * Priority answers (add-inbox-priorities D1, D4, D5): owner of inbox_priority_answers (098). It holds the model's
 * probability for each message and priority, finds the candidate messages that still lack an answer for a current
 * priority, reads a message's text for the request, and writes a batch of answers. The table has no row trigger: a
 * batch moves inbox_attention_policy.revision once, and only when it added or removed a match.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource } from '../../source/contract';
import { getSourceRecord } from '../source/sourceRecords';
import { readProvenancedRetrievalSource } from '../source/sourceRetrieval';
import { documentTitle, indexFields } from '../rag/indexer';
import { attentionParams, attentionPolicy, attentionSql, senderLevels } from './inboxAttention';
import { INBOX_TABLE, listWhere, connectedInboxAccounts, type InboxAccount } from './inboxMembership';
import { readStateParams } from './recordReadState';
import { listPriorities } from './priorities';
import { PRIORITY_MATCH_THRESHOLD } from '../../shared/web/types/priorities';

export { PRIORITY_MATCH_THRESHOLD };
/** Brief asks about a message only when its held time is in this window (D4). */
export const PRIORITY_MATCH_WINDOW_MS = 30 * 86_400_000;
/** The message text a request carries is cut to this many characters (D1). */
export const PRIORITY_TEXT_CHARS = 2400;

/** A candidate message and the current priorities that have no answer for it, by quadrant and rank. */
export interface PriorityWork {
  recordId: string;
  priorities: { id: string; text: string; textUpdatedAt: number }[];
}

/** The model's answer for one message and one priority, for the priority text of `textUpdatedAt`. */
export interface PriorityAnswer {
  recordId: string;
  priorityId: string;
  textUpdatedAt: number;
  probability: number;
}

/** True for a row `m` that lacks an answer for at least one current priority. */
const MISSING_SQL = `EXISTS(SELECT 1 FROM inbox_priorities p WHERE NOT EXISTS(
  SELECT 1 FROM inbox_priority_answers a WHERE a.record_id=m.record_id AND a.priority_id=p.id))`;

function requireTime(now: number): void {
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-priority-time');
}

/**
 * One visible account's candidate messages (D4): featured (`candidate`, a live record), not muted, incoming (not a
 * message of the user), and held at or after `now - PRIORITY_MATCH_WINDOW_MS`. A message with no time is outside the
 * window. Binds `@account` and `@windowStart` with the attention parameters, as inboxAttentionCounts does. A
 * whole-account read uses senderLevels' lookup; a one-record read (`oneRecord`) uses attentionSql's per-record sender
 * rule, the same rule kept for bounded reads.
 */
function candidates(
  db: Db,
  account: InboxAccount,
  policy: ReturnType<typeof attentionPolicy>,
  params: ReturnType<typeof attentionParams>,
  now: number,
  oneRecord = false,
): { where: string; params: Record<string, string | number> } {
  const sender = oneRecord ? null : senderLevels(db, [account]),
    sql = sender ? attentionSql(db, account.source, policy, sender.sql) : attentionSql(db, account.source, policy);
  return {
    where: `${listWhere(account.source, { unread: false, where: sql.candidate })}
      AND NOT ${sql.muted} AND ${sql.incoming} AND m.timestamp>=@windowStart`,
    params: {
      ...readStateParams(account.id),
      ...params,
      ...sender?.params,
      windowStart: now - PRIORITY_MATCH_WINDOW_MS,
    },
  };
}

/**
 * True when `recordId` is a candidate message now: the same filter as missingPriorityWork (a visible Inbox account and
 * candidates()), bound to one record by its primary key.
 */
function isCandidate(db: Db, accountId: string, recordId: string, now: number): boolean {
  const account = connectedInboxAccounts(db).find((a) => a.id === accountId);
  if (!account) return false;
  const { where, params } = candidates(db, account, attentionPolicy(db), attentionParams(db, now), now, true);
  return (
    db
      .prepare(`SELECT 1 FROM ${INBOX_TABLE[account.source]} m WHERE m.record_id=@recordId AND ${where}`)
      .get({ ...params, recordId }) !== undefined
  );
}

/** Each visible Inbox account with its candidate filter. */
function accountCandidates(
  db: Db,
  now: number,
): Array<{ account: InboxAccount; where: string; params: Record<string, string | number> }> {
  const policy = attentionPolicy(db),
    params = attentionParams(db, now);
  return connectedInboxAccounts(db).map((account) => ({ account, ...candidates(db, account, policy, params, now) }));
}

/**
 * Up to `limit` candidate messages that lack an answer for a current priority, newest first across every source
 * (ties by record id), each with only the priorities that have no answer for it. Reads only.
 */
export function missingPriorityWork(db: Db, now: number, limit: number): PriorityWork[] {
  requireTime(now);
  requireSource(Number.isSafeInteger(limit) && limit >= 0, 'invalid-priority-limit');
  if (limit === 0) return [];
  const priorities = listPriorities(db);
  if (!priorities.length) return [];
  const found: Array<{ id: string; at: number }> = [];
  for (const { account, where, params } of accountCandidates(db, now))
    found.push(
      ...(db
        .prepare(
          `SELECT m.record_id id,m.timestamp at FROM ${INBOX_TABLE[account.source]} m WHERE ${where} AND ${MISSING_SQL}
           ORDER BY m.timestamp DESC,m.record_id LIMIT @limit`,
        )
        .all({ ...params, limit }) as Array<{ id: string; at: number }>),
    );
  const chosen = found
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, limit)
    .map((row) => row.id);
  const answered = new Set(
    (
      stmt(
        db,
        'SELECT record_id,priority_id FROM inbox_priority_answers WHERE record_id IN (SELECT value FROM json_each(?))',
      ).all(JSON.stringify(chosen)) as Array<{ record_id: string; priority_id: string }>
    ).map((row) => JSON.stringify([row.record_id, row.priority_id])),
  );
  return chosen.map((recordId) => ({
    recordId,
    priorities: priorities
      .filter((p) => !answered.has(JSON.stringify([recordId, p.id])))
      .map((p) => ({ id: p.id, text: p.text, textUpdatedAt: p.textUpdatedAt })),
  }));
}

/**
 * Candidate messages: `total` is every candidate message in the window (0 when no priority exists), `missing` the
 * ones among them that lack an answer for at least one current priority. Reads only.
 */
export function countPriorityWork(db: Db, now: number): { missing: number; total: number } {
  requireTime(now);
  const counts = { missing: 0, total: 0 };
  if (!listPriorities(db).length) return counts;
  for (const { account, where, params } of accountCandidates(db, now)) {
    const row = db
      .prepare(
        `SELECT count(*) total,coalesce(sum(${MISSING_SQL}),0) missing FROM ${INBOX_TABLE[account.source]} m WHERE ${where}`,
      )
      .get(params) as { missing: number; total: number };
    counts.missing += row.missing;
    counts.total += row.total;
  }
  return counts;
}

/**
 * The read of a message for a request: `ineligible` when the message may not be sent now (send nothing, write
 * nothing), `empty` when it has no text (the caller writes 0), else its text.
 */
export type PriorityMatchText = { kind: 'ineligible' } | { kind: 'empty' } | { kind: 'text'; text: string };

/**
 * The text a request carries for a message (D1), read at send time. The message must still be a candidate at `now`
 * (isCandidate, the work query's own filter); otherwise the result is `ineligible`. The text comes from the record's
 * sanitized source read (reader fields, never the raw payload), read from the source tables (never the Search
 * tables): the title (a chat message with no title has its chat name), the body or else the preview, and the
 * participants (names, addresses, phone numbers or chat handles; a Slack party by name only). No source metadata
 * (labels, folder, mailbox, chat identifier). It is trimmed and cut to PRIORITY_TEXT_CHARS. A cut never ends inside a
 * surrogate pair, and the text never ends in white space. `empty` when the readable source is missing or the text is
 * empty.
 */
export function priorityMatchText(db: Db, recordId: string, now: number): PriorityMatchText {
  requireTime(now);
  const record = getSourceRecord(db, recordId);
  if (!record || !isCandidate(db, record.account_id, recordId, now)) return { kind: 'ineligible' };
  const read = readProvenancedRetrievalSource(db, record);
  if (!read) return { kind: 'empty' };
  let text = [documentTitle(read), read.body || read.preview, indexFields(read).participants]
    .filter((part) => part.trim())
    .join('\n\n')
    .trim()
    .slice(0, PRIORITY_TEXT_CHARS);
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  text = text.trimEnd();
  return text ? { kind: 'text', text } : { kind: 'empty' };
}

/**
 * Writes a batch of answers in one transaction, `answered_at=now`, replacing an existing answer for the same pair. An
 * answer is dropped, and the rest of the batch kept, when its record is not live (missing, or a tombstone such as
 * Delete from Brief leaves) or its priority no longer exists, the
 * priority's `text_updated_at` is not the answer's (the text changed while the request was in flight, D4), or its
 * probability is not a number from 0 to 1 (NaN included). A dropped pair keeps any earlier answer.
 * `matchesChanged` is true when the batch added a match or replaced an answer on the other side of the threshold; only
 * then the batch moves inbox_attention_policy.revision, once (D5).
 */
export function writePriorityAnswers(
  db: Db,
  answers: PriorityAnswer[],
  now: number,
): { written: number; matchesChanged: boolean } {
  requireTime(now);
  if (!answers.length) return { written: 0, matchesChanged: false };
  return db
    .transaction((): { written: number; matchesChanged: boolean } => {
      const current = stmt(
        db,
        `SELECT p.text_updated_at textUpdatedAt,a.probability previous FROM inbox_priorities p
         JOIN source_records r ON r.id=@recordId AND r.state='live'
         LEFT JOIN inbox_priority_answers a ON a.record_id=r.id AND a.priority_id=p.id
         WHERE p.id=@priorityId`,
      );
      const write = stmt(
        db,
        `INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at) VALUES(?,?,?,?)
         ON CONFLICT(record_id,priority_id) DO UPDATE SET probability=excluded.probability,answered_at=excluded.answered_at`,
      );
      let written = 0,
        matchesChanged = false;
      for (const answer of answers) {
        const found = current.get({ recordId: answer.recordId, priorityId: answer.priorityId }) as
          { textUpdatedAt: number; previous: number | null } | undefined;
        if (
          !found ||
          found.textUpdatedAt !== answer.textUpdatedAt ||
          !(answer.probability >= 0 && answer.probability <= 1)
        )
          continue;
        write.run(answer.recordId, answer.priorityId, answer.probability, now);
        written++;
        const match = answer.probability >= PRIORITY_MATCH_THRESHOLD;
        if (found.previous === null ? match : found.previous >= PRIORITY_MATCH_THRESHOLD !== match)
          matchesChanged = true;
      }
      if (matchesChanged) stmt(db, 'UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1').run();
      return { written, matchesChanged };
    })
    .immediate();
}

/**
 * Removes every answer of one record (Delete from Brief acceptance). The registry keeps the record's tombstone row,
 * so the answers' cascade never fires there. Moves no revision itself: the caller's tombstone write moves the
 * record's account attention revision in the same transaction.
 */
export function removePriorityAnswersOfRecord(db: Db, recordId: string): void {
  stmt(db, 'DELETE FROM inbox_priority_answers WHERE record_id=?').run(recordId);
}
