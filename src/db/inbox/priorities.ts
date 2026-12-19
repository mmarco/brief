/**
 * Inbox priorities (add-inbox-priorities D5): owner of inbox_priorities and inbox_priority_state (098). It holds the
 * user's priorities, their order in four quadrants, the Today marks, the group order of active priorities and the
 * facts of the new-day prompt. Each write runs in one transaction and ends by recomputing `group_position`, so
 * readers only join on it. The 098 triggers move inbox_attention_policy.revision on every changed row; a write that
 * changes nothing writes nothing.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource } from '../../source/contract';
import {
  PRIORITY_LIMIT,
  PRIORITY_MATCH_THRESHOLD,
  PRIORITY_TEXT_MAX,
  PriorityRejected,
  type Priority,
  type PriorityQuadrant,
} from '../../shared/web/types/priorities';

interface PriorityRow {
  id: string;
  quadrant: PriorityQuadrant;
  rank: number;
  text: string;
  text_updated_at: number;
  today_marked_at: number | null;
  group_position: number | null;
}

const COLUMNS = 'id,quadrant,rank,text,text_updated_at,today_marked_at,group_position';
const QUADRANTS: readonly PriorityQuadrant[] = [1, 2, 3, 4];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const toPriority = (row: PriorityRow): Priority => ({
  id: row.id,
  quadrant: row.quadrant,
  rank: row.rank,
  text: row.text,
  textUpdatedAt: row.text_updated_at,
  todayMarkedAt: row.today_marked_at,
  groupPosition: row.group_position,
});

const rows = (db: Db): PriorityRow[] =>
  stmt(db, `SELECT ${COLUMNS} FROM inbox_priorities ORDER BY quadrant,rank`).all() as PriorityRow[];

const row = (db: Db, id: string): PriorityRow | undefined =>
  stmt(db, `SELECT ${COLUMNS} FROM inbox_priorities WHERE id=?`).get(id) as PriorityRow | undefined;

function requireRow(db: Db, id: string): PriorityRow {
  const found = row(db, id);
  if (!found) throw new PriorityRejected('not-found');
  return found;
}

function requireTime(now: number): void {
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-priority-time');
}

function requireQuadrant(quadrant: number): asserts quadrant is PriorityQuadrant {
  requireSource((QUADRANTS as readonly number[]).includes(quadrant), 'invalid-priority-quadrant');
}

/**
 * Trims the text and turns each run of white space that holds a line break into one space. Quotes, emoji and other
 * space stay as they are. Refuses an empty result and one longer than PRIORITY_TEXT_MAX (JavaScript `length`).
 */
function normalizedText(text: string): string {
  const normalized = text.replace(/\s+/g, (run) => (/[\n\r\u2028\u2029]/.test(run) ? ' ' : run)).trim();
  if (normalized.length === 0) throw new PriorityRejected('empty');
  if (normalized.length > PRIORITY_TEXT_MAX) throw new PriorityRejected('too-long');
  return normalized;
}

/**
 * D5: active priorities only. First the Today-marked ones by quadrant and rank, then quadrant 1 without a mark, then
 * quadrant 2 without a mark, numbered 0, 1, 2 with no gap. Quadrants 3 and 4 without a mark get NULL. Only rows whose
 * position changes are written.
 */
function recomputeGroupPositions(db: Db): void {
  const all = rows(db);
  const ordered = [
    ...all.filter((p) => p.today_marked_at !== null),
    ...all.filter((p) => p.today_marked_at === null && p.quadrant === 1),
    ...all.filter((p) => p.today_marked_at === null && p.quadrant === 2),
  ];
  const positions = new Map(ordered.map((p, index) => [p.id, index]));
  const update = stmt(db, 'UPDATE inbox_priorities SET group_position=? WHERE id=? AND group_position IS NOT ?');
  for (const p of all) {
    const position = positions.get(p.id) ?? null;
    if (p.group_position !== position) update.run(position, p.id, position);
  }
}

/**
 * Writes each listed quadrant's order as ranks 0..n-1, moving a row into the quadrant that lists it. UNIQUE(quadrant,
 * rank) is checked row by row, so every row of the affected quadrants first gets a distinct negative rank, which no
 * final rank uses. A row whose quadrant or rank changes gets `updated_at=now`.
 */
function writeOrder(db: Db, order: Map<PriorityQuadrant, string[]>, now: number): void {
  const quadrants = [...order.keys()];
  stmt(db, 'UPDATE inbox_priorities SET rank=-1-rank WHERE quadrant IN (?,?)').run(
    quadrants[0],
    quadrants[1] ?? quadrants[0],
  );
  // The stored rank is now -1-rank, so `-1-rank=?` compares with the final rank.
  const place = stmt(
    db,
    `UPDATE inbox_priorities SET quadrant=@quadrant,rank=@rank,
     updated_at=CASE WHEN quadrant=@quadrant AND -1-rank=@rank THEN updated_at ELSE @now END WHERE id=@id`,
  );
  for (const [quadrant, ids] of order) ids.forEach((id, rank) => place.run({ quadrant, rank, now, id }));
}

const idsOf = (db: Db, quadrant: PriorityQuadrant): string[] =>
  stmt(db, 'SELECT id FROM inbox_priorities WHERE quadrant=? ORDER BY rank').pluck().all(quadrant) as string[];

/** Every priority, by quadrant and then rank. */
export function listPriorities(db: Db): Priority[] {
  return rows(db).map(toPriority);
}

/** Adds a priority last in its quadrant. Refuses a 21st priority and a text outside 1 to 200 characters. */
export function addPriority(db: Db, quadrant: PriorityQuadrant, text: string, now: number): Priority {
  requireQuadrant(quadrant);
  requireTime(now);
  const normalized = normalizedText(text);
  return db
    .transaction((): Priority => {
      const count = stmt(db, 'SELECT count(*) FROM inbox_priorities').pluck().get() as number;
      if (count >= PRIORITY_LIMIT) throw new PriorityRejected('limit');
      const rank = stmt(db, 'SELECT count(*) FROM inbox_priorities WHERE quadrant=?').pluck().get(quadrant) as number;
      const id = randomUUID();
      stmt(
        db,
        `INSERT INTO inbox_priorities(id,quadrant,rank,text,text_updated_at,today_marked_at,group_position,created_at,updated_at)
         VALUES(?,?,?,?,?,NULL,NULL,?,?)`,
      ).run(id, quadrant, rank, normalized, now, now, now);
      recomputeGroupPositions(db);
      return toPriority(requireRow(db, id));
    })
    .immediate();
}

/**
 * Changes a priority's text. The same text after normalization writes nothing and keeps `text_updated_at`. A new text
 * moves `text_updated_at` to `now` and deletes the priority's stored answers, which were for the old text.
 */
export function editPriorityText(db: Db, id: string, text: string, now: number): Priority {
  requireTime(now);
  const normalized = normalizedText(text);
  return db
    .transaction((): Priority => {
      const current = requireRow(db, id);
      if (current.text === normalized) return toPriority(current);
      // The answers were for the old text (task 1.3). This update moves the attention revision.
      stmt(db, 'DELETE FROM inbox_priority_answers WHERE priority_id=?').run(id);
      stmt(db, 'UPDATE inbox_priorities SET text=?,text_updated_at=?,updated_at=? WHERE id=?').run(
        normalized,
        now,
        now,
        id,
      );
      recomputeGroupPositions(db);
      return toPriority(requireRow(db, id));
    })
    .immediate();
}

/** Removes a priority; its answers go by cascade and the priorities below it move up. */
export function removePriority(db: Db, id: string, now: number): void {
  requireTime(now);
  db.transaction((): void => {
    const current = requireRow(db, id);
    stmt(db, 'DELETE FROM inbox_priorities WHERE id=?').run(id);
    const below = stmt(db, 'SELECT id FROM inbox_priorities WHERE quadrant=? AND rank>? ORDER BY rank')
      .pluck()
      .all(current.quadrant, current.rank) as string[];
    const shift = stmt(db, 'UPDATE inbox_priorities SET rank=?,updated_at=? WHERE id=?');
    // Ascending order: each row moves into the rank that the row before it just left.
    below.forEach((belowId, offset) => shift.run(current.rank + offset, now, belowId));
    recomputeGroupPositions(db);
  }).immediate();
}

/**
 * Moves a priority to `to.index` of `to.quadrant` (an index past the end places it last). Both quadrants keep ranks
 * 0..n-1. The text, the Today mark and the stored answers stay. A move to the place it holds writes nothing.
 */
export function movePriority(db: Db, id: string, to: { quadrant: PriorityQuadrant; index: number }, now: number): void {
  requireQuadrant(to.quadrant);
  requireSource(Number.isSafeInteger(to.index) && to.index >= 0, 'invalid-priority-index');
  requireTime(now);
  db.transaction((): void => {
    const current = requireRow(db, id);
    const source = idsOf(db, current.quadrant).filter((other) => other !== id);
    const target = current.quadrant === to.quadrant ? source : idsOf(db, to.quadrant);
    const index = Math.min(to.index, target.length);
    if (current.quadrant === to.quadrant && index === current.rank) return;
    target.splice(index, 0, id);
    const order = new Map<PriorityQuadrant, string[]>([[current.quadrant, source]]);
    order.set(to.quadrant, target);
    writeOrder(db, order, now);
    recomputeGroupPositions(db);
  }).immediate();
}

/** Sets or clears a priority's Today mark. Setting a mark that is set keeps its time. */
export function setPriorityToday(db: Db, id: string, marked: boolean, now: number): void {
  requireTime(now);
  db.transaction((): void => {
    const current = requireRow(db, id);
    if ((current.today_marked_at !== null) === marked) return;
    stmt(db, 'UPDATE inbox_priorities SET today_marked_at=?,updated_at=? WHERE id=?').run(marked ? now : null, now, id);
    recomputeGroupPositions(db);
  }).immediate();
}

function clearMarks(db: Db, now: number): void {
  stmt(db, 'UPDATE inbox_priorities SET today_marked_at=NULL,updated_at=? WHERE today_marked_at IS NOT NULL').run(now);
  recomputeGroupPositions(db);
}

/** Clear today's focus: clears every Today mark and nothing else. */
export function clearTodayMarks(db: Db, now: number): void {
  requireTime(now);
  db.transaction((): void => clearMarks(db, now)).immediate();
}

export function priorityState(db: Db): { matchingOn: boolean; resetAt: number; promptDay: string | null } {
  const state = stmt(db, 'SELECT matching_on,reset_at,prompt_day FROM inbox_priority_state WHERE id=1').get() as {
    matching_on: number;
    reset_at: number;
    prompt_day: string | null;
  };
  return { matchingOn: state.matching_on === 1, resetAt: state.reset_at, promptDay: state.prompt_day };
}

/** Main mirrors "matching is on" here so the readers' attention SQL can read it. */
export function setPriorityMatchingOn(db: Db, on: boolean): void {
  const value = on ? 1 : 0;
  stmt(db, 'UPDATE inbox_priority_state SET matching_on=? WHERE id=1 AND matching_on<>?').run(value, value);
}

/** The two persisted consent choices and the revision of their effective matching mode. */
export function priorityContextSettings(db: Db): import('../../shared/web/types/priorities').PriorityContextSettings {
  const row = stmt(
    db,
    'SELECT history_enabled,include_sent_replies,mode_revision,teams_history_enabled,teams_include_sent_replies,teams_mode_revision FROM inbox_priority_state WHERE id=1',
  ).get() as {
    history_enabled: number;
    include_sent_replies: number;
    mode_revision: number;
    teams_history_enabled: number;
    teams_include_sent_replies: number;
    teams_mode_revision: number;
  };
  return {
    historyEnabled: row.history_enabled === 1,
    includeSentReplies: row.include_sent_replies === 1,
    modeRevision: row.mode_revision,
    teamsHistoryEnabled: row.teams_history_enabled === 1,
    teamsIncludeSentReplies: row.teams_include_sent_replies === 1,
    teamsModeRevision: row.teams_mode_revision,
  };
}

/** Save the choices in one write. A narrowing callback runs in the same transaction as the mode change. */
export function setPriorityContextSettings(
  db: Db,
  patch: import('../../shared/web/types/priorities').PriorityContextSettingsPatch,
  onPermissionsNarrowed?: () => void,
): import('../../shared/web/types/priorities').PriorityContextSettings {
  return db
    .transaction(() => {
      const before = priorityContextSettings(db);
      const historyEnabled = patch.historyEnabled ?? before.historyEnabled;
      const includeSentReplies = patch.includeSentReplies ?? before.includeSentReplies;
      const beforeSent = before.historyEnabled && before.includeSentReplies;
      const afterSent = historyEnabled && includeSentReplies;
      const effectiveChange = before.historyEnabled !== historyEnabled || beforeSent !== afterSent;
      const teamsHistoryEnabled = patch.teamsHistoryEnabled ?? before.teamsHistoryEnabled ?? false;
      const teamsIncludeSentReplies = patch.teamsIncludeSentReplies ?? before.teamsIncludeSentReplies ?? false;
      const beforeTeamsSent = !!before.teamsHistoryEnabled && !!before.teamsIncludeSentReplies;
      const afterTeamsSent = teamsHistoryEnabled && teamsIncludeSentReplies;
      const effectiveTeamsChange =
        before.teamsHistoryEnabled !== teamsHistoryEnabled || beforeTeamsSent !== afterTeamsSent;
      if (before.historyEnabled !== historyEnabled || before.includeSentReplies !== includeSentReplies) {
        stmt(
          db,
          `UPDATE inbox_priority_state SET history_enabled=?,include_sent_replies=?,mode_revision=mode_revision+? WHERE id=1`,
        ).run(historyEnabled ? 1 : 0, includeSentReplies ? 1 : 0, effectiveChange ? 1 : 0);
        if ((before.historyEnabled && !historyEnabled) || (beforeSent && !afterSent)) onPermissionsNarrowed?.();
      }
      if (
        before.teamsHistoryEnabled !== teamsHistoryEnabled ||
        before.teamsIncludeSentReplies !== teamsIncludeSentReplies
      ) {
        stmt(
          db,
          `UPDATE inbox_priority_state SET teams_history_enabled=?,teams_include_sent_replies=?,teams_mode_revision=teams_mode_revision+? WHERE id=1`,
        ).run(Number(teamsHistoryEnabled), Number(teamsIncludeSentReplies), Number(effectiveTeamsChange));
        if ((before.teamsHistoryEnabled && !teamsHistoryEnabled) || (beforeTeamsSent && !afterTeamsSent))
          onPermissionsNarrowed?.();
      }
      return priorityContextSettings(db);
    })
    .immediate();
}

/** Matching is on (inbox_priority_state, which main mirrors), as SQL. */
export const PRIORITY_MATCHING_ON_SQL =
  'EXISTS(SELECT 1 FROM inbox_priority_state ps WHERE ps.id=1 AND ps.matching_on=1)';

/**
 * The stored matches (add-inbox-priorities D1), as a FROM and WHERE fragment: answers `pa` at PRIORITY_MATCH_THRESHOLD
 * or more, joined to their priority `p`. The one definition of a match: the wait rule, the per-record match read and
 * the group rank all read it. Callers append `AND ...` conditions.
 */
export const PRIORITY_MATCHES_SQL = `inbox_priority_answers pa JOIN inbox_priorities p ON p.id=pa.priority_id
  WHERE pa.probability>=${PRIORITY_MATCH_THRESHOLD}`;

/**
 * The matches of row `alias` with an active priority (one with a group position, D5), as a FROM and WHERE fragment.
 * A message waits by the priority path when one exists (D6), and its group is the smallest group position among them
 * (D7).
 */
export function activePriorityMatchesSql(alias = 'm'): string {
  return `${PRIORITY_MATCHES_SQL} AND pa.record_id=${alias}.record_id AND p.group_position IS NOT NULL`;
}

/** The group rank of the Always group (add-inbox-priorities D7): after every priority's group position. */
export const ALWAYS_GROUP_RANK = Number.MAX_SAFE_INTEGER;

/** Needs your attention is grouped (D7): matching is on and at least one priority is active. */
export function priorityGroupsInUse(db: Db): boolean {
  return (
    stmt(
      db,
      `SELECT ${PRIORITY_MATCHING_ON_SQL} AND EXISTS(SELECT 1 FROM inbox_priorities WHERE group_position IS NOT NULL)`,
    )
      .pluck()
      .get() === 1
  );
}

/** The group rank of row `alias` (D7): the smallest group position of its active matches, or ALWAYS_GROUP_RANK. */
export function priorityGroupRankSql(alias = 'm'): string {
  return `coalesce((SELECT min(p.group_position) FROM ${activePriorityMatchesSql(alias)}),${ALWAYS_GROUP_RANK})`;
}

/**
 * The Today-mark half of the new-day prompt (design D10) on `day` (a local civil day, YYYY-MM-DD) that starts at
 * `startOfDay`: true when the prompt was not answered on `day` and a Today mark is older than the start of the day.
 * The day compares by inequality, so a day string earlier than the stored one (travel west, a clock change) still
 * asks once. The done half (a counted Done from an earlier day, D8) lives with the done reads; main combines the two.
 * Reads only.
 */
export function priorityDayPrompt(db: Db, day: string, startOfDay: number): boolean {
  requireSource(DAY.test(day), 'invalid-priority-day');
  requireTime(startOfDay);
  const asks = stmt(
    db,
    `SELECT s.prompt_day IS NOT ? AND EXISTS(SELECT 1 FROM inbox_priorities WHERE today_marked_at<?)
     FROM inbox_priority_state s WHERE s.id=1`,
  )
    .pluck()
    .get(day, startOfDay) as number;
  return asks === 1;
}

/**
 * Answers the new-day prompt for `day`. Keep changes nothing else. Reset clears every Today mark and sets `reset_at`
 * to `now`, so every done count starts again from 0. Neither changes a text, a quadrant or a rank.
 */
export function answerPriorityDayPrompt(db: Db, choice: 'keep' | 'reset', day: string, now: number): void {
  requireSource(choice === 'keep' || choice === 'reset', 'invalid-priority-choice');
  requireSource(DAY.test(day), 'invalid-priority-day');
  requireTime(now);
  db.transaction((): void => {
    if (choice === 'reset') {
      clearMarks(db, now);
      stmt(db, 'UPDATE inbox_priority_state SET reset_at=?,prompt_day=? WHERE id=1').run(now, day);
    } else {
      stmt(db, 'UPDATE inbox_priority_state SET prompt_day=? WHERE id=1 AND prompt_day IS NOT ?').run(day, day);
    }
  }).immediate();
}
