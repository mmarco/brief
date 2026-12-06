/**
 * The bounded upgrade of existing data (retain-deleted-source-records, plan section 8; design Decision 6).
 *
 * Migration 079 only adds tables: it scans nothing at startup. This owner converts what the profile already held, in
 * the existing backfill worker, one page (one IMMEDIATE transaction touching at most 50 records) per request,
 * resuming from durable progress (`source_version_backfill_progress`, one row per phase):
 *
 *   records        each live registry record with no lifecycle row and no acquired version: its stored content is
 *                  captured as an `acquired` version, exactly as the source's repository holds it. A source's own
 *                  deletion mark held in place (a WhatsApp tombstone, an Obsidian note missing from its vault)
 *                  becomes Deleted at source through the same transition ingestion uses, retaining only content the
 *                  mark left (an Obsidian note keeps it; a WhatsApp tombstone's body was erased at source, so no
 *                  version is made and nothing is shown as retained). An Obsidian exclusion stays unversioned, as
 *                  ingestion leaves it. Records the registry tombstoned before this upgrade had their content removed
 *                  then, and the registry cannot tell a source deletion from an account Delete: they get nothing.
 *                  Ordered by the registry's TEXT id, which a VACUUM never renumbers.
 *   context-items  each saved copy with no evidence association (`convertLegacyContextItem`): one record each.
 *   tool-calls     each call with a raw source-bearing result and no manifest (`convertLegacyToolCall`): its
 *                  distinct sent records count toward the page's 50-record budget, so a page stops before a call
 *                  that would exceed it; a single call that sent more than 50 records is converted alone, in a
 *                  transaction of its own (its result cannot be split across transactions).
 *
 * Ask's tables are walked by rowid, which a VACUUM may renumber (they have TEXT primary keys). So a chat phase is
 * never done after its first pass: sweep passes then revisit only the rows still lacking an association, and the
 * phase is done after a sweep pass that converted nothing. What still cannot be converted then is counted as
 * `skipped`.
 *
 * Within a page each item is converted under the purge fences first (a record whose Delete from Brief was accepted,
 * or whose account is being deleted, gets nothing written), its version and representation are inserted and its
 * association committed before the duplicate Ask-owned fields are cleared; a crash rolls the whole page back and the
 * next page resumes at the same cursor, and every step skips what is already converted, so repeating a page is a
 * no-op. Nothing here requests a source, a permission or a reconnect, and nothing invents a complete record.
 *
 * Until conversion completes, saved readers and replay read not-yet-converted rows through under the same purge
 * boundary (src/db/ask/sourceEvidence.ts), and account Delete clears an account's unconverted rows itself.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { SourceContractError, type SourceKind } from '../../source/contract';
import type {
  PurgePageResult,
  SourceVersionBackfillPhase,
  SourceVersionBackfillStatus,
} from '../../shared/web/sourceLifecycle';
import { retainableContent, sourceLifecycleMark } from '../../source/sourceDeletion';
import { getSourceConnection } from './sourceAccounts';
import { enqueueProjection } from './sourceProjection';
import { hasRetainedVersionStore, retainSourceDeletion } from './sourceLifecycle';
import { captureSourceVersion } from './sourceVersions';
import type { SourceRecord } from './sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import {
  LEGACY_ITEM_COLUMNS,
  convertLegacyContextItem,
  convertLegacyToolCall,
  isLegacyToolCall,
  legacyToolCallRecords,
  type LegacyContextItemRow,
  type LegacyToolCallRow,
} from '../ask/sourceEvidence';

/** At most this many records per page (one transaction), like every purge and migration page. */
export const BACKFILL_PAGE_LIMIT = 50;

/** The phases, in the order they run: records first, so a copy sent at a record's held revision binds to it. */
export const BACKFILL_PHASES: readonly SourceVersionBackfillPhase[] = ['records', 'context-items', 'tool-calls'];

interface ProgressRow {
  phase: SourceVersionBackfillPhase;
  cursor: string;
  processed: number;
  skipped: number;
  done: number;
}

function progress(db: Db): Map<SourceVersionBackfillPhase, ProgressRow> {
  const rows = stmt(
    db,
    'SELECT phase,cursor,processed,skipped,done FROM source_version_backfill_progress',
  ).all() as ProgressRow[];
  return new Map(rows.map((r) => [r.phase, r]));
}

/** Records: capture held content of live records Brief has no version or lifecycle for. Returns whether it did. */
function backfillRecord(db: Db, record: SourceRecord, now: number): boolean {
  if (record.state !== 'live') return false;
  if (stmt(db, 'SELECT 1 FROM source_record_lifecycle WHERE record_id=?').get(record.id)) return false;
  if (
    stmt(db, 'SELECT 1 FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL LIMIT 1').get(record.id)
  )
    return false;
  // An account being deleted is the account purge's: nothing is captured for it.
  if (stmt(db, "SELECT 1 FROM source_connections WHERE account_id=? AND phase='deleting'").get(record.account_id))
    return false;
  // A kind this build no longer has a repository for holds nothing it can read.
  const repository = (RETRIEVAL_REPOSITORIES as Partial<Record<string, (typeof RETRIEVAL_REPOSITORIES)[SourceKind]>>)[
    record.kind
  ];
  if (!repository) return false;
  const held = repository.readStored(db, record);
  if (!held) return false;
  const mark = sourceLifecycleMark(held.payload);
  if (mark?.kind === 'withheld') return false;
  if (mark?.kind === 'deleted') {
    const content = retainableContent(held.payload);
    if (content) captureSourceVersion(db, record, { ...held, payload: content }, now);
    retainSourceDeletion(db, record, {
      reason: mark.reason,
      sourceDeletedAt: mark.sourceDeletedAt,
      observedAt: mark.observedAt ?? mark.sourceDeletedAt ?? now,
    });
    // Its search document and Contact parties were withdrawn as a removal before the upgrade; retained content now
    // makes it searchable history, so the projection owners re-read it (as ingestion's transition would have).
    if (content) enqueueProjection(db, record, getSourceConnection(db, record.account_id).generation);
    return true;
  }
  captureSourceVersion(db, record, held, now, 'acquired');
  return true;
}

/** What one item's conversion did. `skipped` names a fixed code, never an ID or content. */
type Outcome = { converted: boolean } | { skipped: string };

/** The SQLite error code of a database failure, or null for any other error. */
function sqliteCode(error: unknown): string | null {
  return error instanceof Error && error.name === 'SqliteError' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : null;
}

/**
 * One item in its own savepoint. An item this build cannot read or convert (a payload the source's current
 * validator refuses, a stored value it cannot decode, a constraint one odd legacy row violates) rolls back alone, is
 * left exactly as it was before the upgrade (read through under the same purge boundary), is logged with a fixed code
 * and counted as skipped, instead of holding every later page back forever. Any other database failure (busy, I/O)
 * fails the whole page, which is retried from the same cursor (`backfillSourceVersionsPageRetrying`).
 */
function each(db: Db, work: () => boolean): Outcome {
  try {
    return { converted: db.transaction(work)() };
  } catch (error) {
    const sqlite = sqliteCode(error);
    if (sqlite !== null && !sqlite.startsWith('SQLITE_CONSTRAINT')) throw error;
    const code =
      sqlite !== null ? 'item-constraint' : error instanceof SourceContractError ? error.code : 'item-unreadable';
    console.warn(`[upgrade] item skipped: ${code}`);
    return { skipped: code };
  }
}

/**
 * A chat phase's cursor: the pass (0 is the full walk, later passes sweep), the last rowid, conversions this pass,
 * and the items this pass examined but left unconverted (the final pass's count is the phase's `skipped`).
 */
interface ChatCursor {
  pass: number;
  after: number;
  changed: number;
  left: number;
}
function chatCursor(raw: string): ChatCursor {
  try {
    const c = JSON.parse(raw) as Partial<ChatCursor>;
    if (Number.isSafeInteger(c.pass) && Number.isSafeInteger(c.after) && Number.isSafeInteger(c.changed)) {
      if (Number.isSafeInteger(c.left)) return { pass: c.pass!, after: c.after!, changed: c.changed!, left: c.left! };
      // A sweep an earlier build left mid-pass counted nothing it left: that pass starts over (repeating is a no-op).
      return { pass: Math.max(c.pass!, 1), after: Number.MIN_SAFE_INTEGER, changed: 0, left: 0 };
    }
  } catch {
    // A fresh phase.
  }
  return { pass: 0, after: Number.MIN_SAFE_INTEGER, changed: 0, left: 0 };
}

type ChatPhase = 'context-items' | 'tool-calls';

/** The rows a chat phase still has to convert (the sweep's filter). */
const UNCONVERTED: Record<ChatPhase, string> = {
  'context-items': 'NOT EXISTS(SELECT 1 FROM ask_source_version_refs r WHERE r.context_item_id=t.id)',
  'tool-calls': `t.result_text IS NOT NULL AND t.record_ids_json<>'[]'
    AND NOT EXISTS(SELECT 1 FROM ask_tool_result_manifests m WHERE m.tool_call_id=t.id)`,
};
const CHAT_TABLE: Record<ChatPhase, string> = {
  'context-items': 'chat_context_items',
  'tool-calls': 'chat_tool_calls',
};
const CHAT_COLUMNS: Record<ChatPhase, string> = {
  'context-items': LEGACY_ITEM_COLUMNS,
  'tool-calls': 'id,name,chat_id,message_id,result_text,record_ids_json',
};

const isChatPhase = (phase: SourceVersionBackfillPhase): phase is ChatPhase => phase !== 'records';

/**
 * The rowids a chat page examines next. A sweep's filter walks the whole table, so this read runs before the page
 * takes the write lock; under the lock only these rows are re-read, by rowid.
 */
function chatCandidates(db: Db, phase: ChatPhase, c: ChatCursor, limit: number): number[] {
  const filter = c.pass > 0 ? ` AND ${UNCONVERTED[phase]}` : '';
  return (
    stmt(db, `SELECT t.rowid AS n FROM ${CHAT_TABLE[phase]} t WHERE t.rowid>?${filter} ORDER BY t.rowid LIMIT ?`).all(
      c.after,
      limit,
    ) as Array<{ n: number }>
  ).map((r) => r.n);
}

interface PhaseStep {
  examined: number;
  skipped: number;
  cursor: string;
  done: boolean;
}

function recordsStep(db: Db, cursor: string, limit: number, now: number): PhaseStep {
  const rows = stmt(
    db,
    `SELECT id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state
     FROM source_records WHERE id>? ORDER BY id LIMIT ?`,
  ).all(cursor, limit) as SourceRecord[];
  let skipped = 0;
  for (const row of rows) if ('skipped' in each(db, () => backfillRecord(db, row, now))) skipped++;
  return { examined: rows.length, skipped, cursor: rows.at(-1)?.id ?? cursor, done: rows.length < limit };
}

function chatStep(
  db: Db,
  phase: ChatPhase,
  c: ChatCursor,
  candidates: readonly number[],
  limit: number,
  now: number,
): PhaseStep {
  const filter = c.pass > 0 ? ` AND ${UNCONVERTED[phase]}` : '';
  // The candidates as they are now, under the lock: a row converted or removed since they were chosen drops out.
  const rows = stmt(
    db,
    `SELECT t.rowid AS n,${CHAT_COLUMNS[phase]
      .split(',')
      .map((col) => `t.${col.trim()}`)
      .join(',')} FROM ${CHAT_TABLE[phase]} t
     WHERE t.rowid IN (SELECT value FROM json_each(?))${filter} ORDER BY t.rowid`,
  ).all(JSON.stringify(candidates)) as Array<{ n: number } & (LegacyContextItemRow | LegacyToolCallRow)>;
  let budget = limit;
  let examined = 0;
  let changed = 0;
  let left = 0;
  let after = c.after;
  for (const row of rows) {
    // The records this item's conversion touches: one saved copy's record, or every record a call sent.
    const records =
      phase === 'context-items'
        ? 1
        : isLegacyToolCall(db, row as LegacyToolCallRow)
          ? legacyToolCallRecords(row as LegacyToolCallRow).length
          : 0;
    // A call that does not fit starts the next page; one that alone exceeds the budget gets a page of its own.
    if (examined > 0 && records > budget) break;
    budget -= Math.min(records, budget);
    examined++;
    after = row.n;
    const outcome = each(db, () =>
      phase === 'context-items'
        ? convertLegacyContextItem(db, row as LegacyContextItemRow, now)
        : convertLegacyToolCall(db, row as LegacyToolCallRow, now),
    );
    if ('converted' in outcome && outcome.converted) changed++;
    else left++;
  }
  // Every row was examined: the walk moves past every candidate, including any that dropped out under the lock.
  if (examined === rows.length) after = candidates.at(-1) ?? after;
  const passEnded = examined === rows.length && candidates.length < limit;
  const next: ChatCursor = { ...c, after, changed: c.changed + changed, left: c.left + left };
  if (!passEnded) return { examined, skipped: 0, cursor: JSON.stringify(next), done: false };
  // The first pass always sweeps; a sweep that converted nothing ends the phase.
  if (c.pass === 0 || next.changed > 0)
    return {
      examined,
      skipped: 0,
      cursor: JSON.stringify({ pass: c.pass + 1, after: Number.MIN_SAFE_INTEGER, changed: 0, left: 0 }),
      done: false,
    };
  // That final sweep read only unconverted rows and converted none of them: what it examined is what is left.
  return { examined, skipped: next.left, cursor: JSON.stringify(next), done: true };
}

/**
 * One bounded page of the upgrade (the backfill worker's request): items of the first phase not yet done, touching at
 * most `limit` (1–50) records (a single call that sent more is converted alone), in one IMMEDIATE transaction with the
 * phase's progress. `processed` counts the items examined; `done` is true once every phase has finished (then a page
 * changes nothing). Throws `invalid-backfill-page-limit`.
 */
export function backfillSourceVersionsPage(db: Db, limit: number, now: number = Date.now()): PurgePageResult {
  if (!Number.isInteger(limit) || limit < 1 || limit > BACKFILL_PAGE_LIMIT)
    throw new SourceContractError('invalid-backfill-page-limit');
  if (!hasRetainedVersionStore(db)) return { processed: 0, done: true };
  // A chat page's candidates are chosen before the lock (see `chatCandidates`), for the phase and cursor read then.
  const planned = ((): { phase: ChatPhase; cursor: string; candidates: number[] } | null => {
    const state = progress(db);
    const phase = BACKFILL_PHASES.find((p) => state.get(p)?.done !== 1);
    if (!phase || !isChatPhase(phase)) return null;
    const cursor = state.get(phase)?.cursor ?? '';
    return { phase, cursor, candidates: chatCandidates(db, phase, chatCursor(cursor), limit) };
  })();
  return db
    .transaction((): PurgePageResult => {
      const state = progress(db);
      const phase = BACKFILL_PHASES.find((p) => state.get(p)?.done !== 1);
      if (!phase) return { processed: 0, done: true };
      const cursor = state.get(phase)?.cursor ?? '';
      let step: PhaseStep;
      if (isChatPhase(phase)) {
        const c = chatCursor(cursor);
        // Another page moved the phase meanwhile (never in the worker's one-at-a-time schedule): choose again.
        const candidates =
          planned?.phase === phase && planned.cursor === cursor
            ? planned.candidates
            : chatCandidates(db, phase, c, limit);
        step = chatStep(db, phase, c, candidates, limit, now);
      } else step = recordsStep(db, cursor, limit, now);
      // Records are walked once, so each failure is counted as it happens; a chat phase counts what is left at its end.
      stmt(
        db,
        `INSERT INTO source_version_backfill_progress(phase,cursor,processed,skipped,done,updated_at)
         VALUES(@phase,@cursor,@n,@skipped,@done,@now)
         ON CONFLICT(phase) DO UPDATE SET cursor=excluded.cursor,processed=processed+excluded.processed,
           skipped=CASE WHEN @phase='records' THEN skipped+excluded.skipped ELSE excluded.skipped END,
           done=excluded.done,updated_at=excluded.updated_at`,
      ).run({ phase, cursor: step.cursor, n: step.examined, skipped: step.skipped, done: step.done ? 1 : 0, now });
      return { processed: step.examined, done: step.done && phase === BACKFILL_PHASES.at(-1) };
    })
    .immediate();
}

/** The waits before each retry of a page that met a transient lock; past the last, the page fails. */
export const BACKFILL_RETRY_DELAYS_MS: readonly number[] = [250, 1000, 4000];

const isTransient = (error: unknown): boolean => {
  const code = sqliteCode(error);
  return code !== null && (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'));
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * One page, as the upgrade's driver runs it: a page that met a transient lock (SQLITE_BUSY, SQLITE_LOCKED: another
 * writer held the profile past the connection's busy timeout) rolled back whole, so it is run again from the same
 * cursor after each of `BACKFILL_RETRY_DELAYS_MS`. Any other failure, or a lock that outlasts every delay, rejects.
 */
export async function backfillSourceVersionsPageRetrying(
  db: Db,
  limit: number,
  options: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<PurgePageResult> {
  const sleep = options.sleep ?? wait;
  for (let attempt = 0; ; attempt++) {
    try {
      return backfillSourceVersionsPage(db, limit, (options.now ?? Date.now)());
    } catch (error) {
      const delay = BACKFILL_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isTransient(error)) throw error;
      console.warn(`[upgrade] page retried: ${sqliteCode(error)}`);
      await sleep(delay);
    }
  }
}

/**
 * The upgrade's honest progress (a read the window can show): complete only once every phase finished, and
 * `skipped` counts the items it could not convert (left as before the upgrade), so a finish with skipped items is
 * never a clean one.
 */
export function sourceVersionBackfillStatus(db: Db): SourceVersionBackfillStatus {
  if (!hasRetainedVersionStore(db)) return { complete: true, phase: null, examined: 0, skipped: 0 };
  const state = progress(db);
  const phase = BACKFILL_PHASES.find((p) => state.get(p)?.done !== 1) ?? null;
  const examined = [...state.values()].reduce((sum, r) => sum + r.processed, 0);
  const skipped = [...state.values()].reduce((sum, r) => sum + r.skipped, 0);
  return { complete: phase === null, phase, examined, skipped };
}
