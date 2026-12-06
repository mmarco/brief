/**
 * AI-assisted Group suggestions (refresh-people-and-suggest-groups D5, D7, D8): runs, suggestions, review drafts,
 * dismissals and acceptance. The one owner of these tables.
 *
 * A suggestion is not a Contact Group. Its draft holds the user's edits and no later run overwrites it. Only
 * acceptance creates an ordinary local Group, through contactGroups.ts, in the same transaction as the members, the
 * chosen priority, the acceptance and the receipt. Evidence is stored as record references, never as text; migration
 * 091's triggers drop those references and the generated reason when a record is removed.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { getSourceRecord } from '../source/sourceRecords';
import { readRetrievalSource } from '../source/sourceRetrieval';
import { groupEvidenceEligibleSql } from './contactGroupSuggestionInput';
import { addToGroup, createGroup, groupNameKey } from './contactGroups';
import { contactKindSql } from './contactEntityKind';
import { contactHiddenSql } from './contactProfiles';
import { contactRecognitionOf } from './contactRecognition';
import { peopleMatchSql } from './personMatch';
import {
  GROUP_SUGGESTION_LIMITS as LIMITS,
  type AcceptGroupSuggestionRequest,
  type GroupMemberCandidatesPage,
  type GroupSuggestionCoverage,
  type GroupSuggestionDetail,
  type GroupSuggestionDraft,
  type GroupSuggestionDraftPatch,
  type GroupSuggestionError,
  type GroupSuggestionEvidence,
  type GroupSuggestionLevel,
  type GroupSuggestionReceipt,
  type GroupSuggestionSource,
  type GroupSuggestionsPage,
  type GroupSuggestionState,
  type GroupSuggestionSummary,
} from '../../shared/web/contactGroupSuggestions';

export class GroupSuggestionRepositoryError extends Error {
  constructor(readonly code: GroupSuggestionError) {
    super(code);
    this.name = 'GroupSuggestionRepositoryError';
  }
}
const fail = (code: GroupSuggestionError): never => {
  throw new GroupSuggestionRepositoryError(code);
};

// ─── Runs (D5) ────────────────────────────────────────────────────────────────────────────────────────────────────

export type GroupSuggestionRunState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface GroupSuggestionRunRow {
  id: string;
  trigger: 'automatic' | 'retry';
  state: GroupSuggestionRunState;
  promptHash: string;
  promptRevision: number;
  route: string;
  settingsGeneration: number;
  inputFingerprint: string | null;
  coverage: GroupSuggestionCoverage | null;
  failure: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export function createGroupSuggestionRun(
  db: Db,
  run: {
    trigger: 'automatic' | 'retry';
    promptHash: string;
    promptRevision: number;
    route: string;
    settingsGeneration: number;
  },
  now: number,
): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO contact_group_suggestion_runs(id,trigger,state,prompt_hash,prompt_revision,route,settings_generation,created_at)
    VALUES(?,?,'queued',?,?,?,?,?)`,
  ).run(id, run.trigger, run.promptHash, run.promptRevision, run.route, run.settingsGeneration, now);
  return id;
}

/** Move a run on: running stamps its start (the automatic budget counts starts), an end state stamps its finish. */
export function updateGroupSuggestionRun(
  db: Db,
  id: string,
  patch: {
    state: GroupSuggestionRunState;
    inputFingerprint?: string | undefined;
    coverage?: GroupSuggestionCoverage | undefined;
    failure?: string | null | undefined;
    inputs?: ReadonlyArray<{ recordId: string; revision: number }> | undefined;
  },
  now: number,
): void {
  db.transaction(() => {
    db.prepare(
      `UPDATE contact_group_suggestion_runs SET state=@state,
        input_fingerprint=COALESCE(@fingerprint,input_fingerprint),
        coverage_json=COALESCE(@coverage,coverage_json),
        failure=CASE WHEN @hasFailure THEN @failure ELSE failure END,
        started_at=CASE WHEN @state='running' AND started_at IS NULL THEN @now ELSE started_at END,
        finished_at=CASE WHEN @state IN ('succeeded','failed','cancelled','interrupted') THEN @now ELSE finished_at END
      WHERE id=@id`,
    ).run({
      id,
      state: patch.state,
      fingerprint: patch.inputFingerprint ?? null,
      coverage: patch.coverage ? JSON.stringify(patch.coverage) : null,
      hasFailure: patch.failure !== undefined ? 1 : 0,
      failure: patch.failure ?? null,
      now,
    });
    if (patch.inputs) {
      const insert = db.prepare(
        'INSERT OR REPLACE INTO contact_group_suggestion_run_inputs(run_id,record_id,revision) VALUES(?,?,?)',
      );
      for (const input of patch.inputs) insert.run(id, input.recordId, input.revision);
    }
  })();
}

interface RunDbRow {
  id: string;
  trigger: 'automatic' | 'retry';
  state: GroupSuggestionRunState;
  prompt_hash: string;
  prompt_revision: number;
  route: string;
  settings_generation: number;
  input_fingerprint: string | null;
  coverage_json: string | null;
  failure: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}
const runOf = (row: RunDbRow): GroupSuggestionRunRow => ({
  id: row.id,
  trigger: row.trigger,
  state: row.state,
  promptHash: row.prompt_hash,
  promptRevision: row.prompt_revision,
  route: row.route,
  settingsGeneration: row.settings_generation,
  inputFingerprint: row.input_fingerprint,
  coverage: row.coverage_json ? (JSON.parse(row.coverage_json) as GroupSuggestionCoverage) : null,
  failure: row.failure,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export function groupSuggestionRun(db: Db, id: string): GroupSuggestionRunRow | null {
  const row = db.prepare('SELECT * FROM contact_group_suggestion_runs WHERE id=?').get(id) as RunDbRow | undefined;
  return row ? runOf(row) : null;
}

/** The newest run, whatever its state. */
export function latestGroupSuggestionRun(db: Db): GroupSuggestionRunRow | null {
  const row = db
    .prepare('SELECT * FROM contact_group_suggestion_runs ORDER BY created_at DESC,rowid DESC LIMIT 1')
    .get() as RunDbRow | undefined;
  return row ? runOf(row) : null;
}

/** Automatic run starts since `since`, for the rolling budget. */
export function automaticRunStartsSince(db: Db, since: number): number[] {
  return (
    db
      .prepare(
        `SELECT started_at FROM contact_group_suggestion_runs WHERE trigger='automatic' AND started_at IS NOT NULL
        AND started_at>=? ORDER BY started_at`,
      )
      .all(since) as Array<{ started_at: number }>
  ).map((row) => row.started_at);
}

/** The latest succeeded run's input fingerprint under a prompt hash: unchanged input is not analyzed again. */
export function lastSucceededFingerprint(db: Db, promptHash: string): string | null {
  return (
    (db
      .prepare(
        `SELECT input_fingerprint FROM contact_group_suggestion_runs WHERE state='succeeded' AND prompt_hash=?
        ORDER BY finished_at DESC,rowid DESC LIMIT 1`,
      )
      .pluck()
      .get(promptHash) as string | null | undefined) ?? null
  );
}

/** At startup: a run that was queued or running has no recorded completion and becomes Interrupted (D5). */
export function interruptActiveGroupSuggestionRuns(db: Db, now: number): number {
  return db
    .prepare(
      `UPDATE contact_group_suggestion_runs SET state='interrupted',finished_at=?,failure='interrupted'
      WHERE state IN ('queued','running')`,
    )
    .run(now).changes;
}

// ─── Publication (D6, D7) ─────────────────────────────────────────────────────────────────────────────────────────

export interface PublishedSuggestion {
  name: string;
  reason: string;
  memberIds: string[];
  evidence: Array<{ recordId: string; revision: number }>;
}

/** Folded name: equal ignoring case, composition, accents and spacing. */
function foldedName(name: string): string {
  return groupNameKey(name).normalize('NFKD').replace(/\p{M}/gu, '');
}

export function suggestionFingerprint(promptHash: string, name: string, memberIds: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([promptHash, foldedName(name), [...new Set(memberIds)].sort()]))
    .digest('hex')
    .slice(0, 32);
}

/** Local Groups with exactly this folded name and member set. */
function exactLocalGroupExists(db: Db, name: string, memberIds: readonly string[]): boolean {
  const wanted = [...new Set(memberIds)].sort().join('\u0000');
  const groups = db.prepare('SELECT id,name FROM contact_groups').all() as Array<{ id: string; name: string }>;
  for (const group of groups) {
    if (foldedName(group.name) !== foldedName(name)) continue;
    const members = (
      db
        .prepare(
          `SELECT DISTINCT h.contact_id FROM contact_group_members m JOIN contact_identity_holders h
          ON h.identity_kind='local' AND h.identity_value=m.local_id WHERE m.group_id=? ORDER BY h.contact_id`,
        )
        .all(group.id) as Array<{ contact_id: string }>
    )
      .map((row) => row.contact_id)
      .join('\u0000');
    if (members === wanted) return true;
  }
  return false;
}

/**
 * Publish validated suggestions of one run. Each new proposal gets its draft at once (the original name and members,
 * By priority), so reads never write. A dismissed, already suggested or exactly saved proposal is skipped, and
 * no existing draft, accepted Group or dismissal changes. Returns the new suggestion IDs.
 */
export function publishGroupSuggestions(
  db: Db,
  input: {
    runId: string;
    promptHash: string;
    promptRevision: number;
    coverage: GroupSuggestionCoverage;
    suggestions: readonly PublishedSuggestion[];
  },
  now: number,
): string[] {
  const eligibleEvidence = db.prepare(
    `SELECT 1 FROM source_records r JOIN source_connections c ON c.account_id=r.account_id
    WHERE r.id=? AND r.revision=? AND ${groupEvidenceEligibleSql('r', 'c', db)}`,
  );
  return db
    .transaction(() => {
      const published: string[] = [];
      for (const suggestion of input.suggestions) {
        const members = [...new Set(suggestion.memberIds)];
        const fingerprint = suggestionFingerprint(input.promptHash, suggestion.name, members);
        if (db.prepare('SELECT 1 FROM contact_group_suggestion_dismissals WHERE fingerprint=?').get(fingerprint))
          continue;
        // Only evidence that is still eligible at this revision is published; a proposal with none left is dropped.
        const eligible = suggestion.evidence.filter((ref) => !!eligibleEvidence.get(ref.recordId, ref.revision));
        if (!eligible.length) continue;
        const existing = db
          .prepare('SELECT id,state,evidence_state FROM contact_group_suggestions WHERE fingerprint=?')
          .get(fingerprint) as { id: string; state: GroupSuggestionState; evidence_state: string } | undefined;
        if (existing) {
          // A pending suggestion whose evidence was removed is renewed with the new evidence; its draft stays.
          if (existing.state === 'pending' && existing.evidence_state === 'unavailable') {
            db.prepare(
              `UPDATE contact_group_suggestions SET reason=?,evidence_state='available',coverage_json=?,run_id=?,
              revision=revision+1,updated_at=? WHERE id=?`,
            ).run(suggestion.reason, JSON.stringify(input.coverage), input.runId, now, existing.id);
            db.prepare('DELETE FROM contact_group_suggestion_evidence WHERE suggestion_id=?').run(existing.id);
            const renewed = db.prepare(
              'INSERT OR IGNORE INTO contact_group_suggestion_evidence(suggestion_id,record_id,revision,position) VALUES(?,?,?,?)',
            );
            eligible.forEach((ref, position) => renewed.run(existing.id, ref.recordId, ref.revision, position));
          }
          continue;
        }
        if (exactLocalGroupExists(db, suggestion.name, members)) continue;
        const id = randomUUID();
        const name = suggestion.name.normalize('NFC').trim().replace(/\s+/g, ' ');
        db.prepare(
          `INSERT INTO contact_group_suggestions(id,run_id,name,reason,prompt_hash,prompt_revision,fingerprint,state,
          coverage_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'pending',?,?,?)`,
        ).run(
          id,
          input.runId,
          name,
          suggestion.reason,
          input.promptHash,
          input.promptRevision,
          fingerprint,
          JSON.stringify(input.coverage),
          now,
          now,
        );
        const member = db.prepare(
          'INSERT INTO contact_group_suggestion_members(suggestion_id,contact_id,position) VALUES(?,?,?)',
        );
        members.forEach((contactId, position) => member.run(id, contactId, position));
        const evidence = db.prepare(
          'INSERT OR IGNORE INTO contact_group_suggestion_evidence(suggestion_id,record_id,revision,position) VALUES(?,?,?,?)',
        );
        eligible.forEach((ref, position) => evidence.run(id, ref.recordId, ref.revision, position));
        db.prepare(
          `INSERT INTO contact_group_suggestion_drafts(suggestion_id,name,level,revision,created_at,updated_at)
          VALUES(?,?,'usual',1,?,?)`,
        ).run(id, name, now, now);
        const draftMember = db.prepare(
          `INSERT INTO contact_group_suggestion_draft_members(suggestion_id,contact_id,origin,position)
          VALUES(?,?,'suggested',?)`,
        );
        members.forEach((contactId, position) => draftMember.run(id, contactId, position));
        published.push(id);
      }
      return published;
    })
    .immediate();
}

/** Every selected record is still current (same revision, eligible) and every candidate Contact still visible. */
export function groupSuggestionInputCurrent(
  db: Db,
  input: { records: ReadonlyArray<{ recordId: string; revision: number }>; candidateIds: readonly string[] },
): boolean {
  const eligible = db.prepare(
    `SELECT 1 FROM source_records r JOIN source_connections c ON c.account_id=r.account_id
    WHERE r.id=? AND r.revision=? AND ${groupEvidenceEligibleSql('r', 'c', db)}`,
  );
  if (!input.records.every((record) => !!eligible.get(record.recordId, record.revision))) return false;
  if (!input.candidateIds.length) return true;
  const visible = db
    .prepare(
      `SELECT count(*) FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?)) AND NOT ${contactHiddenSql('c')}`,
    )
    .pluck()
    .get(JSON.stringify(input.candidateIds)) as number;
  return visible === new Set(input.candidateIds).size;
}

/**
 * Publish a completed run only if its evidence and candidates are still current, in one immediate transaction, so a
 * purge or account deletion committed by another process cannot land between the check and publication (D6, D9).
 * Returns whether it published; a stale run is recorded as cancelled.
 */
export function publishGroupSuggestionRun(
  db: Db,
  input: {
    runId: string;
    promptHash: string;
    promptRevision: number;
    coverage: GroupSuggestionCoverage;
    records: ReadonlyArray<{ recordId: string; revision: number }>;
    candidateIds: readonly string[];
    suggestions: readonly PublishedSuggestion[];
  },
  now: number,
): boolean {
  return db
    .transaction(() => {
      if (!groupSuggestionInputCurrent(db, input)) {
        updateGroupSuggestionRun(db, input.runId, { state: 'cancelled', failure: 'stale' }, now);
        return false;
      }
      publishGroupSuggestions(db, input, now);
      updateGroupSuggestionRun(db, input.runId, { state: 'succeeded', failure: null }, now);
      return true;
    })
    .immediate();
}

// ─── Reads (D10) ──────────────────────────────────────────────────────────────────────────────────────────────────

interface SuggestionDbRow {
  id: string;
  name: string;
  reason: string | null;
  prompt_revision: number;
  state: GroupSuggestionState;
  evidence_state: 'available' | 'unavailable';
  revision: number;
  coverage_json: string;
  accepted_group_id: string | null;
  created_at: number;
  member_count: number;
}

const SUGGESTION_COLUMNS = `s.id,s.name,s.reason,s.prompt_revision,s.state,s.evidence_state,s.revision,s.coverage_json,
  s.accepted_group_id,s.created_at,
  (SELECT count(*) FROM contact_group_suggestion_draft_members dm WHERE dm.suggestion_id=s.id) member_count`;

function summaryOf(row: SuggestionDbRow, currentPromptRevision: number | undefined): GroupSuggestionSummary {
  return {
    id: row.id,
    name: row.name,
    memberCount: row.member_count,
    state: row.state,
    reason: row.reason,
    evidenceAvailable: row.evidence_state === 'available',
    previousInstructions: currentPromptRevision !== undefined && row.prompt_revision !== currentPromptRevision,
    revision: row.revision,
    createdAt: row.created_at,
  };
}

/** Pending suggestions, newest first, at most 50 per page. */
export function listContactGroupSuggestions(
  db: Db,
  opts: { cursor?: string | undefined; limit?: number | undefined; currentPromptRevision?: number | undefined },
): GroupSuggestionsPage {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 50));
  let after: [number, string] | null = null;
  if (opts.cursor !== undefined) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(opts.cursor, 'base64url').toString('utf8'));
      if (!Array.isArray(parsed) || typeof parsed[0] !== 'number' || typeof parsed[1] !== 'string') throw Error();
      after = [parsed[0], parsed[1]];
    } catch {
      fail('invalid-suggestion-cursor');
    }
  }
  const rows = db
    .prepare(
      `SELECT ${SUGGESTION_COLUMNS} FROM contact_group_suggestions s WHERE s.state='pending'
      ${after ? 'AND (s.created_at<? OR (s.created_at=? AND s.id<?))' : ''}
      ORDER BY s.created_at DESC,s.id DESC LIMIT ?`,
    )
    .all(...(after ? [after[0], after[0], after[1]] : []), limit + 1) as SuggestionDbRow[];
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => summaryOf(row, opts.currentPromptRevision)),
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.created_at, last.id])).toString('base64url')
        : null,
  };
}

/** A member is available when its Contact still exists under that ID, is visible and is not merged away. */
function memberStates(
  db: Db,
  ids: readonly string[],
): Map<string, { available: boolean; displayName: string; status: 'known' | 'unknown' }> {
  const out = new Map<string, { available: boolean; displayName: string; status: 'known' | 'unknown' }>();
  if (!ids.length) return out;
  const rows = db
    .prepare(
      `SELECT c.id,c.display_name,${contactHiddenSql('c')} hidden FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids)) as Array<{ id: string; display_name: string; hidden: number }>;
  const recognition = contactRecognitionOf(
    db,
    rows.map((r) => r.id),
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const id of ids) {
    const row = byId.get(id);
    out.set(id, {
      available: !!row && row.hidden === 0,
      displayName: row?.display_name ?? 'Contact unavailable',
      status: recognition.get(id)?.status === 'known' ? 'known' : 'unknown',
    });
  }
  return out;
}

function draftOf(db: Db, suggestionId: string): GroupSuggestionDraft & { states: ReturnType<typeof memberStates> } {
  const draft = db
    .prepare('SELECT name,level,revision FROM contact_group_suggestion_drafts WHERE suggestion_id=?')
    .get(suggestionId) as { name: string; level: GroupSuggestionLevel; revision: number } | undefined;
  if (!draft) return fail('suggestion-not-found');
  const members = db
    .prepare(
      'SELECT contact_id,origin FROM contact_group_suggestion_draft_members WHERE suggestion_id=? ORDER BY position,contact_id',
    )
    .all(suggestionId) as Array<{ contact_id: string; origin: 'suggested' | 'added' }>;
  const states = memberStates(
    db,
    members.map((m) => m.contact_id),
  );
  return {
    name: draft.name,
    level: draft.level,
    revision: draft.revision,
    members: members.map((m) => ({
      contactId: m.contact_id,
      displayName: states.get(m.contact_id)!.displayName,
      status: states.get(m.contact_id)!.status,
      origin: m.origin,
      available: states.get(m.contact_id)!.available,
    })),
    states,
  };
}

/** The draft members' current mapping: acceptance refuses a review made against another. */
function contactsRevisionOf(db: Db, draft: GroupSuggestionDraft): string {
  // Each member's identities and name too: a Contact merged into a surviving member changes its mapping (D7).
  const identities = draft.members.length
    ? (db
        .prepare(
          `SELECT contact_id,identity_kind,identity_value,shared FROM contact_identity_holders
          WHERE contact_id IN (SELECT value FROM json_each(?)) ORDER BY contact_id,identity_kind,identity_value`,
        )
        .all(JSON.stringify(draft.members.map((m) => m.contactId))) as unknown[])
    : [];
  return createHash('sha256')
    .update(JSON.stringify([draft.members.map((m) => [m.contactId, m.available, m.displayName]), identities]))
    .digest('hex')
    .slice(0, 24);
}

function evidenceOf(db: Db, suggestionId: string): GroupSuggestionEvidence[] {
  const rows = db
    .prepare(
      `SELECT e.record_id,r.kind,COALESCE(a.label,a.account_key) label,
        (r.id IS NOT NULL AND ${groupEvidenceEligibleSql('r', 'c', db)}) eligible
      FROM contact_group_suggestion_evidence e
      LEFT JOIN source_records r ON r.id=e.record_id
      LEFT JOIN source_connections c ON c.account_id=r.account_id
      LEFT JOIN source_accounts a ON a.id=r.account_id
      WHERE e.suggestion_id=? ORDER BY e.position`,
    )
    .all(suggestionId) as Array<{ record_id: string; kind: string; label: string | null; eligible: number | null }>;
  return rows.map((row) => {
    const record = row.eligible ? getSourceRecord(db, row.record_id) : undefined;
    const read = record ? readRetrievalSource(db, record) : undefined;
    return {
      recordId: row.record_id,
      source: row.kind as GroupSuggestionSource,
      accountLabel: row.label ?? '',
      date: read?.timestamp ?? null,
      title: read?.title?.trim() ? read.title.trim().slice(0, 200) : null,
      available: row.eligible === 1,
    };
  });
}

export function getContactGroupSuggestion(
  db: Db,
  opts: { suggestionId: string; currentPromptRevision?: number | undefined },
): GroupSuggestionDetail | null {
  const row = db
    .prepare(`SELECT ${SUGGESTION_COLUMNS} FROM contact_group_suggestions s WHERE s.id=?`)
    .get(opts.suggestionId) as SuggestionDbRow | undefined;
  if (!row) return null;
  const { states: _states, ...draft } = draftOf(db, row.id);
  const evidence = evidenceOf(db, row.id);
  return {
    ...summaryOf(row, opts.currentPromptRevision),
    // Evidence that is no longer eligible (an account disconnecting) cannot support acceptance either.
    evidenceAvailable: row.evidence_state === 'available' && evidence.some((e) => e.available),
    evidence,
    coverage: JSON.parse(row.coverage_json) as GroupSuggestionCoverage,
    draft,
    contactsRevision: contactsRevisionOf(db, draft),
    acceptedGroupId: row.accepted_group_id,
  };
}

/**
 * Visible Contacts matching `query`, A–Z, excluding the draft's members before the limit; at most 50 per page. Any
 * visible Contact the manual Group owner permits can be added.
 */
export function searchGroupMemberCandidates(
  db: Db,
  opts: {
    suggestionId: string;
    query: string;
    cursor?: string | undefined;
    limit?: number | undefined;
    region?: string | undefined;
  },
): GroupMemberCandidatesPage {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 25));
  if (!opts.query.trim()) return { items: [], nextCursor: null };
  let after: [string, string] | null = null;
  if (opts.cursor !== undefined) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(opts.cursor, 'base64url').toString('utf8'));
      if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') throw Error();
      after = [parsed[0], parsed[1]];
    } catch {
      fail('invalid-suggestion-cursor');
    }
  }
  const hit = peopleMatchSql(db, opts.query, opts.region ?? 'US');
  const kindSql = contactKindSql('c', db);
  const rows = db
    .prepare(
      `SELECT c.id,c.display_name,${kindSql} kind FROM contacts c
      WHERE c.id IN (SELECT contact_id FROM (${hit.sql})) AND NOT ${contactHiddenSql('c')}
        AND c.id NOT IN (SELECT contact_id FROM contact_group_suggestion_draft_members WHERE suggestion_id=?)
        ${after ? 'AND (c.display_name COLLATE NOCASE>? COLLATE NOCASE OR (c.display_name COLLATE NOCASE=? COLLATE NOCASE AND c.id>?))' : ''}
      ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT ?`,
    )
    .all(...hit.params, opts.suggestionId, ...(after ? [after[0], after[0], after[1]] : []), limit + 1) as Array<{
    id: string;
    display_name: string;
    kind: 'person' | 'service';
  }>;
  const page = rows.slice(0, limit);
  const recognition = contactRecognitionOf(
    db,
    page.map((r) => r.id),
  );
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      contactId: row.id,
      displayName: row.display_name,
      status: recognition.get(row.id)?.status === 'known' ? 'known' : 'unknown',
      kind: row.kind,
    })),
    nextCursor:
      rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.display_name, last.id])).toString('base64url')
        : null,
  };
}

// ─── Writes (main only) ───────────────────────────────────────────────────────────────────────────────────────────

function requireSuggestion(db: Db, id: string): { state: GroupSuggestionState; revision: number; name: string } {
  const row = db.prepare('SELECT state,revision,name FROM contact_group_suggestions WHERE id=?').get(id) as
    { state: GroupSuggestionState; revision: number; name: string } | undefined;
  return row ?? fail('suggestion-not-found');
}

/**
 * Save a draft edit by compare-and-swap. A stale revision is refused and the saved draft stays. Added members must be
 * visible Contacts; the draft holds at most 500 distinct members and may be empty (creation refuses that).
 */
export function saveContactGroupSuggestionDraft(
  db: Db,
  request: { suggestionId: string; expectedRevision: number; patch: GroupSuggestionDraftPatch },
  now: number,
): GroupSuggestionDraft {
  return db
    .transaction(() => {
      const suggestion = requireSuggestion(db, request.suggestionId);
      if (suggestion.state !== 'pending') fail('suggestion-changed');
      const current = db
        .prepare('SELECT revision FROM contact_group_suggestion_drafts WHERE suggestion_id=?')
        .pluck()
        .get(request.suggestionId) as number | undefined;
      if (current === undefined) fail('suggestion-not-found');
      if (current !== request.expectedRevision) fail('draft-changed');
      const { patch } = request;
      const remove = new Set(patch.remove ?? []);
      const add = [...new Set(patch.add ?? [])].filter((id) => !remove.has(id));
      if (add.length) {
        const visible = new Set(
          (
            db
              .prepare(
                `SELECT c.id FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?)) AND NOT ${contactHiddenSql('c')}`,
              )
              .all(JSON.stringify(add)) as Array<{ id: string }>
          ).map((r) => r.id),
        );
        if (add.some((id) => !visible.has(id))) fail('invalid-member');
      }
      if (remove.size)
        db.prepare(
          'DELETE FROM contact_group_suggestion_draft_members WHERE suggestion_id=? AND contact_id IN (SELECT value FROM json_each(?))',
        ).run(request.suggestionId, JSON.stringify([...remove]));
      const position =
        (db
          .prepare(
            'SELECT COALESCE(max(position)+1,0) FROM contact_group_suggestion_draft_members WHERE suggestion_id=?',
          )
          .pluck()
          .get(request.suggestionId) as number) ?? 0;
      const insert = db.prepare(
        `INSERT OR IGNORE INTO contact_group_suggestion_draft_members(suggestion_id,contact_id,origin,position)
        VALUES(?,?,'added',?)`,
      );
      add.forEach((id, index) => insert.run(request.suggestionId, id, position + index));
      const count = db
        .prepare('SELECT count(*) FROM contact_group_suggestion_draft_members WHERE suggestion_id=?')
        .pluck()
        .get(request.suggestionId) as number;
      if (count > LIMITS.reviewMembersMax) fail('too-many-members');
      const name = patch.name !== undefined ? patch.name.slice(0, 200) : undefined;
      if (patch.level !== undefined && !['forward', 'usual', 'quiet'].includes(patch.level)) fail('invalid-member');
      db.prepare(
        `UPDATE contact_group_suggestion_drafts SET name=COALESCE(?,name),level=COALESCE(?,level),revision=revision+1,
        updated_at=? WHERE suggestion_id=?`,
      ).run(name ?? null, patch.level ?? null, now, request.suggestionId);
      const { states: _states, ...draft } = draftOf(db, request.suggestionId);
      return draft;
    })
    .immediate();
}

/** Dismiss: the same name and original members under the same prompt never come back. No Group is written. */
export function dismissContactGroupSuggestion(
  db: Db,
  request: { suggestionId: string; expectedRevision: number },
  now: number,
): void {
  db.transaction(() => {
    const suggestion = requireSuggestion(db, request.suggestionId);
    if (suggestion.state !== 'pending' || suggestion.revision !== request.expectedRevision) fail('suggestion-changed');
    const fingerprint = db
      .prepare('SELECT fingerprint FROM contact_group_suggestions WHERE id=?')
      .pluck()
      .get(request.suggestionId) as string;
    db.prepare('INSERT OR IGNORE INTO contact_group_suggestion_dismissals(fingerprint,dismissed_at) VALUES(?,?)').run(
      fingerprint,
      now,
    );
    db.prepare(
      `UPDATE contact_group_suggestions SET state='dismissed',revision=revision+1,updated_at=? WHERE id=?`,
    ).run(now, request.suggestionId);
  }).immediate();
}

/**
 * Create the reviewed Group (D8): name, final members and priority, the acceptance and its receipt, in one
 * transaction. A repeated request ID returns the original receipt. Any refusal or failure leaves no partial Group and
 * keeps the draft. The priority is the new Group's level: no personal override or default is written, and existing
 * attention precedence applies at once.
 */
export function acceptContactGroupSuggestion(
  db: Db,
  request: AcceptGroupSuggestionRequest,
  now: number,
): GroupSuggestionReceipt {
  const receiptOf = (): GroupSuggestionReceipt | null => {
    const row = db
      .prepare(
        'SELECT request_id,suggestion_id,group_id,group_name,member_count,level FROM contact_group_suggestion_receipts WHERE request_id=?',
      )
      .get(request.requestId) as
      | {
          request_id: string;
          suggestion_id: string;
          group_id: string;
          group_name: string;
          member_count: number;
          level: GroupSuggestionLevel;
        }
      | undefined;
    return row
      ? {
          requestId: row.request_id,
          suggestionId: row.suggestion_id,
          groupId: row.group_id,
          groupName: row.group_name,
          memberCount: row.member_count,
          level: row.level,
        }
      : null;
  };
  return db
    .transaction(() => {
      const repeated = receiptOf();
      if (repeated) {
        if (repeated.suggestionId !== request.suggestionId) fail('suggestion-changed');
        return repeated;
      }
      const suggestion = requireSuggestion(db, request.suggestionId);
      if (suggestion.state !== 'pending' || suggestion.revision !== request.expectedSuggestionRevision)
        fail('suggestion-changed');
      const { states, ...draft } = draftOf(db, request.suggestionId);
      if (draft.revision !== request.expectedDraftRevision) fail('draft-changed');
      if (contactsRevisionOf(db, draft) !== request.expectedContactsRevision) fail('members-changed');
      if (draft.members.some((m) => !states.get(m.contactId)?.available)) fail('members-changed');
      if (!draft.members.length) fail('members-required');
      if (draft.members.length > LIMITS.reviewMembersMax) fail('too-many-members');
      const detail = db
        .prepare('SELECT evidence_state FROM contact_group_suggestions WHERE id=?')
        .pluck()
        .get(request.suggestionId) as string;
      const eligible = evidenceOf(db, request.suggestionId).some((e) => e.available);
      if (detail !== 'available' || !eligible) fail('evidence-unavailable');
      const group = createGroup(db, draft.name, now, draft.level);
      for (const member of draft.members) addToGroup(db, group.id, member.contactId, now);
      db.prepare(
        `UPDATE contact_group_suggestions SET state='accepted',accepted_group_id=?,revision=revision+1,updated_at=?
        WHERE id=?`,
      ).run(group.id, now, request.suggestionId);
      db.prepare(
        `INSERT INTO contact_group_suggestion_receipts(request_id,suggestion_id,group_id,group_name,member_count,level,created_at)
        VALUES(?,?,?,?,?,?,?)`,
      ).run(request.requestId, request.suggestionId, group.id, group.name, draft.members.length, draft.level, now);
      return receiptOf()!;
    })
    .immediate();
}
