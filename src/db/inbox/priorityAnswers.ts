/**
 * Priority answers (add-inbox-priorities D1, D4, D5): owner of inbox_priority_answers (098). It holds the model's
 * probability for each message and priority, finds the candidate messages that still lack an answer for a current
 * priority, reads a message's text for the request, and writes a batch of answers. The table has no row trigger: a
 * batch moves inbox_attention_policy.revision once, and only when it added or removed a match.
 */
import { createHash } from 'node:crypto';
import { groundPriorityTarget } from '../../shared/node/groundPriorityTarget';
import { readSlackPriorityHistory } from './slackPriorityHistory';
import { readTeamsPriorityHistory } from './teamsPriorityHistory';
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource } from '../../source/contract';
import { getSourceRecord } from '../source/sourceRecords';
import { readProvenancedRetrievalSource } from '../source/sourceRetrieval';
import { documentTitle, indexFields } from '../rag/indexer';
import { attentionCursorScope, attentionParams, attentionPolicy, attentionSql, senderLevels } from './inboxAttention';
import { INBOX_TABLE, inboxIdentitySql, listWhere, connectedInboxAccounts, type InboxAccount } from './inboxMembership';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { inboxDateBounds } from '../../shared/web/inboxDateRange';
import { readStateParams, UNREAD_SQL } from './recordReadState';
import { listPriorities, priorityContextSettings } from './priorities';
import { PRIORITY_MATCH_THRESHOLD } from '../../shared/web/types/priorities';
import { PRIORITY_SUMMARY_TEXT_CHARS } from './priorityRowSummaryBody';

export { PRIORITY_MATCH_THRESHOLD };
/** Brief asks about a message only when its held time is in this window (D4). */

/** The message text a request carries is cut to this many characters (D1). */
export const PRIORITY_TEXT_CHARS = PRIORITY_SUMMARY_TEXT_CHARS;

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

export interface RankedDecisionCache {
  key: string;
  scores: Record<string, number>;
}

/** Cache keys are hashes of the exact request inputs and protocol. Never return a legacy answer as a hit. */
export function readRankedDecisionCache(
  db: Db,
  items: {
    recordId: string;
    key: string;
    fallbackKeys?: string[];
    modeRevision: number;
    evidenceSignature: string | null;
  }[],
): Record<string, { scores: Record<string, number>; stored: Record<string, number> }> {
  const read = stmt(
    db,
    'SELECT input_key inputKey,scores_json scores FROM inbox_priority_decision_cache WHERE record_id=?',
  );
  const answers = stmt(
    db,
    `SELECT priority_id priorityId,probability FROM inbox_priority_answers
     WHERE record_id=? AND mode_revision=? AND evidence_signature IS ?`,
  );
  const found: Record<string, { scores: Record<string, number>; stored: Record<string, number> }> = {};
  for (const { recordId, key, fallbackKeys, modeRevision, evidenceSignature } of items) {
    const row = read.get(recordId) as { inputKey: string; scores: string } | undefined;
    if (row && (row.inputKey === key || fallbackKeys?.includes(row.inputKey)))
      found[recordId] = {
        scores: JSON.parse(row.scores) as Record<string, number>,
        stored: Object.fromEntries(
          (answers.all(recordId, modeRevision, evidenceSignature) as { priorityId: string; probability: number }[]).map(
            ({ priorityId, probability }) => [priorityId, probability],
          ),
        ),
      };
  }
  return found;
}

export function readRankedRankingCache(
  db: Db,
  priorityId: string,
  key: string,
): { id: string; score: number }[] | undefined {
  const row = stmt(
    db,
    'SELECT scores_json scores FROM inbox_priority_ranking_cache WHERE priority_id=? AND input_key=?',
  ).get(priorityId, key) as { scores: string } | undefined;
  return row ? (JSON.parse(row.scores) as { id: string; score: number }[]) : undefined;
}

export function writeRankedRankingCache(
  db: Db,
  priorityId: string,
  key: string,
  scores: { id: string; score: number }[],
): void {
  stmt(
    db,
    `INSERT INTO inbox_priority_ranking_cache(priority_id,input_key,scores_json)
     SELECT id,?,? FROM inbox_priorities WHERE id=? AND group_position IS NOT NULL
     ON CONFLICT(priority_id) DO UPDATE SET input_key=excluded.input_key,scores_json=excluded.scores_json`,
  ).run(key, JSON.stringify(scores), priorityId);
}

/**
 * The consent mode revision an answer of `source` was made under: Slack's and Teams' own (each source's earlier
 * context has its own consent), none for a source that sends no earlier context. An answer from another revision is
 * missing.
 */
const MODE_REVISION_COLUMN: Partial<Record<InboxSource, string>> = {
  slack: 'mode_revision',
  teams: 'teams_mode_revision',
};
/** True for a row `m` that lacks an answer for at least one current priority. */
const missingSql = (source: InboxSource) => {
  const column = MODE_REVISION_COLUMN[source];
  return `EXISTS(SELECT 1 FROM inbox_priorities p WHERE NOT EXISTS(
  SELECT 1 FROM inbox_priority_answers a WHERE a.record_id=m.record_id AND a.priority_id=p.id${column ? ` AND a.mode_revision=(SELECT ${column} FROM inbox_priority_state WHERE id=1)` : ''}))`;
};

function requireTime(now: number): void {
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-priority-time');
}

/**
 * One visible account's candidate messages (D4): featured (`candidate`, a live record), not muted, incoming (not a
 * message of the user), and held within the last 14 local dates. A message with no time is outside the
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
  const bounds = inboxDateBounds('14-days', now);
  return {
    where: `${listWhere(account.source, { unread: false, where: sql.candidate })}
      AND NOT ${sql.muted} AND ${sql.incoming} AND m.timestamp>=@windowStart AND m.timestamp<@windowEnd`,
    params: {
      ...readStateParams(account.id, now),
      ...params,
      ...sender?.params,
      windowStart: bounds.from,
      windowEnd: bounds.before,
    },
  };
}

/**
 * True when `recordId` is a candidate message now: the same filter as missingPriorityWork (a visible Inbox account and
 * candidates()), bound to one record by its primary key.
 */
export function isPriorityMatchCandidate(db: Db, accountId: string, recordId: string, now: number): boolean {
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

/** Ranking includes previously scored candidates. Only IDs cross this reader boundary. */
export function priorityRankingCorpus(db: Db, now: number) {
  requireTime(now);
  const priorities = listPriorities(db).filter((p) => p.groupPosition !== null);
  const targets: { id: string; conversation: string; unread: number; at: number }[] = [];
  if (priorities.length) {
    for (const { account, where, params } of accountCandidates(db, now)) {
      const identity = inboxIdentitySql(account.source);
      const thread =
        account.source === 'slack'
          ? "coalesce(nullif(m.thread_ts,''),CASE WHEN m.conversation_kind='im' THEN '' ELSE m.ts END)"
          : account.source === 'teams'
            ? "coalesce(m.parent,'')"
            : "''";
      const rows = db
        .prepare(
          `SELECT m.record_id id,
        json_array(m.account_id,${identity},${thread}) conversation,
        ${UNREAD_SQL[account.source]} unread, m.timestamp at
        FROM ${INBOX_TABLE[account.source]} m WHERE ${where}`,
        )
        .all(params) as typeof targets;
      for (const row of rows) targets.push(row);
    }
    targets.sort((a, b) => b.unread - a.unread || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return { priorities, targets, fence: priorityRankingFence(db, now) };
}

/** Scope of the evidence that may leave this machine during ranking. */
export function priorityRankingFence(db: Db, now: number): string {
  return JSON.stringify([
    inboxDateBounds('14-days', now).from,
    attentionCursorScope(db, {}, now),
    priorityContextSettings(db).modeRevision,
    priorityContextSettings(db).teamsModeRevision,
    listPriorities(db)
      .filter((p) => p.groupPosition !== null)
      .map((p) => [p.id, p.textUpdatedAt, p.text])
      .sort(),
  ]);
}

/** Reuse the evidence reader for pre-dispatch checks. Requests use a bounded number of targets. */
export function priorityInputs(db: Db, ids: string[], now: number, budget: number) {
  return ids.map((id) => preparePriorityInput(db, id, now, budget));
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
  const found: Array<{ id: string; at: number; unread: number }> = [];
  for (const { account, where, params } of accountCandidates(db, now))
    found.push(
      ...(db
        .prepare(
          `SELECT m.record_id id,m.timestamp at,${UNREAD_SQL[account.source]} unread FROM ${INBOX_TABLE[account.source]} m WHERE ${where} AND ${missingSql(account.source)}
           ORDER BY unread DESC,m.timestamp DESC,m.record_id LIMIT @limit`,
        )
        .all({ ...params, limit }) as Array<{ id: string; at: number; unread: number }>),
    );
  const chosen = found
    .sort((a, b) => b.unread - a.unread || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, limit)
    .map((row) => row.id);
  const answered = new Set(
    (
      stmt(
        db,
        `SELECT a.record_id,a.priority_id FROM inbox_priority_answers a JOIN source_records r ON r.id=a.record_id
         WHERE a.record_id IN (SELECT value FROM json_each(?)) AND (r.kind NOT IN ('slack','teams') OR
         a.mode_revision=(SELECT CASE r.kind WHEN 'teams' THEN teams_mode_revision ELSE mode_revision END
           FROM inbox_priority_state WHERE id=1))`,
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
        `SELECT count(*) total,coalesce(sum(${missingSql(account.source)}),0) missing FROM ${INBOX_TABLE[account.source]} m WHERE ${where}`,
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
export interface PriorityEvidence {
  recordId: string;
  modeRevision: number;
  signature: string;
  budget: number;
  turns: { itemId: string; outgoing: boolean }[];
}
export type PriorityMatchText =
  | { kind: 'ineligible' }
  | { kind: 'empty'; evidence?: PriorityEvidence }
  | { kind: 'text'; text: string; evidence?: PriorityEvidence };

/**
 * The text a request carries for a message (D1), read at send time. The message must still be a candidate at `now`
 * (isPriorityMatchCandidate, the work query's own filter); otherwise the result is `ineligible`. The text comes from the record's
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
  if (!record || !isPriorityMatchCandidate(db, record.account_id, recordId, now)) return { kind: 'ineligible' };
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

export function preparePriorityInput(db: Db, recordId: string, now: number, budget: number): PriorityMatchText {
  const target = priorityMatchText(db, recordId, now);
  const kind = target.kind === 'ineligible' ? null : getSourceRecord(db, recordId)?.kind;
  if (target.kind === 'ineligible' || (kind !== 'slack' && kind !== 'teams')) return target;
  const mode = priorityContextSettings(db);
  // Each source's earlier context has its own consent and its own mode revision (unify-teams-shared-surfaces 5.5).
  const history =
    target.kind !== 'text'
      ? []
      : kind === 'slack'
        ? mode.historyEnabled
          ? readSlackPriorityHistory(db, recordId, mode.includeSentReplies, undefined, now)
          : []
        : mode.teamsHistoryEnabled === true
          ? teamsHistoryOf(db, recordId, mode.teamsIncludeSentReplies === true, now)
          : [];
  const { state, used } = groundPriorityTarget(target.kind === 'text' ? target.text : '', history, budget);
  const turns = used.map(({ itemId, outgoing }) => ({ itemId, outgoing }));
  const signature = createHash('sha256')
    .update(JSON.stringify([state, turns]))
    .digest('hex');
  const modeRevision = kind === 'teams' ? (mode.teamsModeRevision ?? 0) : mode.modeRevision;
  const evidence = { recordId, signature, turns, modeRevision, budget };
  return target.kind === 'empty' ? { kind: 'empty', evidence } : { kind: 'text', text: state, evidence };
}

/** The earlier Teams turns of one Teams record, as groundPriorityTarget takes them. */
function teamsHistoryOf(
  db: Db,
  recordId: string,
  includeSentReplies: boolean,
  now: number,
): { itemId: string; text: string; outgoing: boolean }[] {
  const target = stmt(
    db,
    `SELECT a.account_key account,m.conversation,m.message FROM teams_messages m
    JOIN source_accounts a ON a.id=m.account_id WHERE m.record_id=?`,
  ).get(recordId) as { account: string; conversation: string; message: string } | undefined;
  if (!target) return [];
  return readTeamsPriorityHistory(db, target, includeSentReplies, now).map((turn) => ({
    itemId: turn.id,
    text: turn.text,
    outgoing: turn.outgoing,
  }));
}

/** Honor a narrower disclosure in the same transaction as the setting. Preserve aged matches. */
export function suppressDisallowedPriorityHistory(db: Db, now: number): void {
  const mode = priorityContextSettings(db);
  const bounds = inboxDateBounds('14-days', now);
  // A Teams decision of another Teams mode is removed with its cache (migration 128's mode trigger does the same on
  // every change of the Teams mode).
  const staleTeams = `SELECT a.record_id FROM inbox_priority_answers a JOIN teams_messages tm ON tm.record_id=a.record_id
    WHERE a.mode_revision<>?`;
  stmt(db, `DELETE FROM inbox_priority_decision_cache WHERE record_id IN (${staleTeams})`).run(
    mode.teamsModeRevision ?? 0,
  );
  const teamsRemoved = stmt(db, `DELETE FROM inbox_priority_answers WHERE record_id IN (${staleTeams})`).run(
    mode.teamsModeRevision ?? 0,
  );
  const removed = stmt(
    db,
    `DELETE FROM inbox_priority_answers WHERE evidence_dependencies_json IS NOT NULL
    AND record_id IN (SELECT record_id FROM slack_messages WHERE timestamp>=? AND timestamp<?)
    AND EXISTS (SELECT 1 FROM json_each(evidence_dependencies_json,'$.turns') d
      WHERE ?=0 OR (json_extract(d.value,'$.outgoing')=1 AND ?=0))`,
  ).run(bounds.from, bounds.before, Number(mode.historyEnabled), Number(mode.includeSentReplies));
  if (removed.changes || teamsRemoved.changes)
    stmt(db, 'UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1').run();
}

interface RefreshRow {
  priorityId: string;
  signature: string;
  manifest: string;
  revision: number;
}

function evidenceScope(db: Db, now: number): string {
  // Sender recognition can change across accounts. Reuse Inbox's full attention revision fence.
  return JSON.stringify([
    inboxDateBounds('14-days', now).from,
    attentionCursorScope(db, {}, now),
    priorityContextSettings(db).teamsModeRevision,
  ]);
}

/** Identify evidence changes off the main thread. A bounded page lets other reader work proceed. */
export function priorityEvidencePage(db: Db, now: number, after: string, previousScope?: string) {
  const mode = priorityContextSettings(db);
  const changes: { recordId: string; priorityId: string; signature: string; revision: number; suppress: boolean }[] =
    [];
  const scope = evidenceScope(db, now);
  if (!after && scope === previousScope) return { changes, scope, next: null };
  const bounds = inboxDateBounds('14-days', now);
  const slackPage = mode.historyEnabled && !after.startsWith('teams:');
  const ids = slackPage
    ? (stmt(
        db,
        `SELECT m.record_id FROM slack_messages m WHERE m.record_id>? AND m.timestamp>=? AND m.timestamp<?
    AND EXISTS(SELECT 1 FROM inbox_priority_answers a WHERE a.record_id=m.record_id AND a.evidence_signature IS NOT NULL)
    ORDER BY m.record_id LIMIT 32`,
      )
        .pluck()
        .all(after, bounds.from, bounds.before) as string[])
    : [];
  for (const recordId of ids) {
    const rows = stmt(
      db,
      `SELECT priority_id priorityId,evidence_signature signature,evidence_dependencies_json manifest,
      mode_revision revision FROM inbox_priority_answers WHERE record_id=? AND evidence_signature IS NOT NULL`,
    ).all(recordId) as RefreshRow[];
    const current = new Map<number, PriorityMatchText>();
    for (const row of rows) {
      const { budget, turns } = JSON.parse(row.manifest) as Pick<PriorityEvidence, 'budget' | 'turns'>;
      const read = current.get(budget) ?? preparePriorityInput(db, recordId, now, budget);
      current.set(budget, read);
      if (read.kind === 'ineligible' || !read.evidence || read.evidence.signature === row.signature) continue;
      const missing = turns
        .filter((t) => !read.evidence?.turns.some((s) => s.itemId === t.itemId))
        .map((t) => t.itemId);
      const suppress =
        missing.length > 0 &&
        readSlackPriorityHistory(db, recordId, mode.includeSentReplies, missing, now).length !== missing.length;
      if (suppress || row.revision === mode.modeRevision)
        changes.push({
          recordId,
          priorityId: row.priorityId,
          signature: row.signature,
          revision: row.revision,
          suppress,
        });
    }
  }
  if (ids.length === 32) return { changes, scope, next: ids[ids.length - 1]! };
  // Teams decisions, after the Slack ones, under a cursor of their own: `teams:` and the last record id.
  const teamsAfter = after.startsWith('teams:') ? after.slice('teams:'.length) : '';
  const teamsIds = stmt(
    db,
    `SELECT a.record_id FROM inbox_priority_answers a JOIN teams_messages tm ON tm.record_id=a.record_id
    WHERE a.record_id>? AND a.evidence_signature IS NOT NULL GROUP BY a.record_id ORDER BY a.record_id LIMIT 32`,
  )
    .pluck()
    .all(teamsAfter) as string[];
  for (const recordId of teamsIds) {
    const rows = stmt(
      db,
      `SELECT priority_id priorityId,evidence_signature signature,mode_revision revision,
      coalesce(json_extract(evidence_dependencies_json,'$.budget'),0) budget
      FROM inbox_priority_answers WHERE record_id=? AND evidence_signature IS NOT NULL`,
    ).all(recordId) as { priorityId: string; signature: string; revision: number; budget: number }[];
    const current = new Map<number, PriorityMatchText>();
    for (const row of rows) {
      const read = current.get(row.budget) ?? preparePriorityInput(db, recordId, now, row.budget);
      current.set(row.budget, read);
      if (
        read.kind !== 'ineligible' &&
        read.evidence?.signature === row.signature &&
        read.evidence.modeRevision === row.revision
      )
        continue;
      changes.push({
        recordId,
        priorityId: row.priorityId,
        signature: row.signature,
        revision: row.revision,
        suppress: true,
      });
    }
  }
  return {
    changes,
    scope,
    next: teamsIds.length === 32 ? `teams:${teamsIds[teamsIds.length - 1]!}` : null,
  };
}

export function invalidatePriorityEvidence(
  db: Db,
  page: ReturnType<typeof priorityEvidencePage>,
  now: number,
): { removed: boolean; stale: boolean } {
  return db
    .transaction(() => {
      if (page.scope !== evidenceScope(db, now)) return { removed: false, stale: true };
      let removed = 0;
      for (const { recordId, priorityId, signature, revision, suppress } of page.changes) {
        const predicate = ' WHERE record_id=? AND priority_id=? AND evidence_signature=? AND mode_revision=?';
        // A Teams decision whose evidence changed is removed with its cache, as before the fold (5.5).
        if (getSourceRecord(db, recordId)?.kind === 'teams') {
          const result = stmt(db, 'DELETE FROM inbox_priority_answers' + predicate).run(
            recordId,
            priorityId,
            signature,
            revision,
          );
          removed += result.changes;
          if (result.changes) stmt(db, 'DELETE FROM inbox_priority_decision_cache WHERE record_id=?').run(recordId);
          continue;
        }
        const result = stmt(
          db,
          (suppress ? 'DELETE FROM inbox_priority_answers' : 'UPDATE inbox_priority_answers SET mode_revision=-1') +
            predicate,
        ).run(recordId, priorityId, signature, revision);
        if (suppress) removed += result.changes;
      }
      if (removed) stmt(db, 'UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1').run();
      return { removed: removed > 0, stale: false };
    })
    .immediate();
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
  evidence?: PriorityEvidence,
): { written: number; matchesChanged: boolean } {
  requireTime(now);
  if (!answers.length) return { written: 0, matchesChanged: false };
  return db
    .transaction((): { written: number; matchesChanged: boolean } => {
      if (evidence) {
        const read = preparePriorityInput(db, evidence.recordId, now, evidence.budget);
        if (
          read.kind === 'ineligible' ||
          read.evidence?.signature !== evidence.signature ||
          read.evidence.modeRevision !== evidence.modeRevision ||
          answers.some((a) => a.recordId !== evidence.recordId)
        )
          return { written: 0, matchesChanged: false };
      }
      const current = stmt(
        db,
        `SELECT p.text_updated_at textUpdatedAt,a.probability previous FROM inbox_priorities p
         JOIN source_records r ON r.id=@recordId AND r.state='live'
         LEFT JOIN inbox_priority_answers a ON a.record_id=r.id AND a.priority_id=p.id
         WHERE p.id=@priorityId`,
      );
      const write = stmt(
        db,
        `INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at,mode_revision,evidence_signature,evidence_dependencies_json) VALUES(?,?,?,?,?,?,?)
         ON CONFLICT(record_id,priority_id) DO UPDATE SET probability=excluded.probability,answered_at=excluded.answered_at,
         mode_revision=excluded.mode_revision,evidence_signature=excluded.evidence_signature,evidence_dependencies_json=excluded.evidence_dependencies_json`,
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
        write.run(
          answer.recordId,
          answer.priorityId,
          answer.probability,
          now,
          evidence?.modeRevision ?? 0,
          evidence?.signature ?? null,
          evidence ? JSON.stringify({ budget: evidence.budget, turns: evidence.turns }) : null,
        );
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

/** Check the same target, direction, evidence and active priorities inside the main write transaction. */
export function writeRankedPriorityAnswers(
  db: Db,
  answers: PriorityAnswer[],
  now: number,
  input: Exclude<PriorityMatchText, { kind: 'ineligible' }>,
  cache?: RankedDecisionCache,
): boolean {
  return db
    .transaction(() => {
      const first = answers[0];
      if (!first) return false;
      const fresh = preparePriorityInput(db, first.recordId, now, input.evidence?.budget ?? 0);
      if (
        fresh.kind !== input.kind ||
        (input.kind === 'text' && (fresh.kind !== 'text' || fresh.text !== input.text)) ||
        fresh.evidence?.signature !== input.evidence?.signature ||
        fresh.evidence?.modeRevision !== input.evidence?.modeRevision
      )
        return false;
      const active = new Set(
        listPriorities(db)
          .filter((p) => p.groupPosition !== null)
          .map((p) => p.id),
      );
      const eligible = answers.filter((a) => a.recordId === first.recordId && active.has(a.priorityId));
      const result = writePriorityAnswers(db, eligible, now, input.evidence);
      if (cache && eligible.length === answers.length && result.written === eligible.length)
        stmt(
          db,
          `INSERT INTO inbox_priority_decision_cache(record_id,input_key,scores_json) VALUES(?,?,?)
         ON CONFLICT(record_id) DO UPDATE SET input_key=excluded.input_key,scores_json=excluded.scores_json`,
        ).run(first.recordId, cache.key, JSON.stringify(cache.scores));
      return result.matchesChanged;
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
  stmt(db, 'DELETE FROM inbox_priority_decision_cache WHERE record_id=?').run(recordId);
}
