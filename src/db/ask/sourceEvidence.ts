import { zonedMidnightMs } from '../../shared/node/time';
import { meetingRowsForIds, selectMeetingIds, type MeetingRow } from '../source/meetingSelection';
import type { MeetingSelection } from '../../shared/web/meetingSelection';
/**
 * Source-owned Ask evidence (retain-deleted-source-records, design Decision 4; plan section 5).
 *
 * What a tool sent the model is an exact sanitized REPRESENTATION owned by a record's retained source version
 * (`source_evidence_representations`, cascading with the version), never an Ask-owned copy. Ask owns only
 * associations:
 *
 *   chat_tool_calls ──< ask_tool_result_manifests (ordered segments)
 *                          text   : exact non-source text of the result (keys, counts, notes, user-made labels)
 *                          source : one record's own object (exact JSON)                    ┐ representation +
 *                          value  : a record-derived string (a thread name, a card name)    │ every owner record in
 *                          object : a record-derived object (a name suggestion)             │ ask_tool_result_
 *                          result : a whole result that cannot be separated by record       ┘ segment_owners
 *   chat_tool_calls / chat_context_items ──< ask_source_version_refs (record ID, version, representation, epoch)
 *
 * so `chat_context_items.body_snapshot`, its source metadata JSON and `chat_tool_calls.result_text` hold no source
 * text for anything written since this change (`finishToolCall`). Saved readers and replay materialize from the
 * manifest and representation (`materializeToolCall`), behind the purge boundary: a segment with ANY owner whose
 * Delete from Brief was accepted, or whose account is being deleted, materializes as a content-free "Deleted from
 * Brief" marker before any purge page runs, and the purge owner (`purgeRecordEvidence`, from
 * src/db/source/sourceRecordPurge.ts) then removes every representation the record owns or co-owns in every chat
 * and branch. Rows written before this change are read through under the same boundary until the bounded upgrade
 * converts them (plan section 8).
 *
 * Owners. A record object is owned by its record (and by any record a derived value inside it came from). A
 * record-derived value elsewhere in a result is owned by every record it came from: tools report those values by
 * JSON path through an internal side channel (`SegmentOwners`, carried in the MCP result's `_meta`, never in the
 * model-visible JSON). A user-made label or a value no record supplied stays text.
 *
 * Version resolution for a sent record (`resolveSentVersion`): the version the tool read (its provenance), else an
 * acquired version at exactly the sent revision, else the retained version of a record Deleted at source, else a
 * `sent-evidence` version: no StoredSource, the exact sent revision, owning only this evidence (never current, never
 * in Search or new record reads). Nothing is captured from storage here (that is the bounded upgrade's). A purged
 * record gets no version: its association is recorded content-free.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { materializeFileMarkers } from './fileEvidence';
import { stmt } from '../statements';
import type { SourceEntry } from '../../shared/web/types';
import { UNAVAILABLE_TOOL_RESULT, type SourceVersionRef } from '../../shared/web/sourceLifecycle';
import { canonical, fingerprint } from '../../source/fingerprint';
import { requireSource, type SourceKind } from '../../source/contract';
import { getSourceLifecycle, hasRetainedVersionStore, isRecordPurged } from '../source/sourceLifecycle';
import { SOURCE_VERSION_CODEC, getCurrentSourceVersion, nextVersionSeq } from '../source/sourceVersions';
import { getSourceRecord } from '../source/sourceRecords';

/** Whether the profile holds source-owned evidence (migration 079); older profiles keep Ask's legacy copies. */
export const hasSourceEvidenceStore = hasRetainedVersionStore;

/** A record-derived value in a tool result's data, by its JSON path, and every record it came from. */
export interface SegmentOwners {
  path: ReadonlyArray<string | number>;
  recordIds: readonly string[];
}

/** A record segment whose evidence was deleted from Brief: its opaque identity only. */
export function deletedRecordSegment(recordId: string): string {
  return JSON.stringify({
    id: recordId,
    deletedFromBrief: true,
    note: 'Deleted from Brief: this source evidence is no longer available.',
  });
}
/** A record-derived string whose source was deleted from Brief. */
export const DELETED_VALUE = JSON.stringify('Deleted from Brief');
/** A record-derived object whose source was deleted from Brief. */
export const DELETED_OBJECT = JSON.stringify({ deletedFromBrief: true });

/** What the model reads for a record whose access was lost (complete-uat-ws05-search-drive D5, REV-28). */
export const ACCESS_LOST_NOTE = 'Access lost: this Drive file is no longer shared with you.';
/** A record segment whose access was lost, in a later model request: its opaque identity only. */
export function accessLostRecordSegment(recordId: string): string {
  return JSON.stringify({ id: recordId, accessLost: true, note: ACCESS_LOST_NOTE });
}
const ACCESS_LOST_MARKER: Record<'value' | 'object' | 'result', string> = {
  value: JSON.stringify('Access lost'),
  object: JSON.stringify({ accessLost: true }),
  result: JSON.stringify({ unavailable: true, note: ACCESS_LOST_NOTE }),
};
/**
 * The record's access was lost (complete-uat-ws05-search-drive D5): saved readers and citations keep showing its
 * evidence, but no later model request receives it. `record` is an SQL expression.
 */
const accessLostSql = (record: string): string =>
  `EXISTS(SELECT 1 FROM source_record_lifecycle al WHERE al.record_id=${record} AND al.state='access-lost')`;

type SegmentKind = 'source' | 'value' | 'object' | 'result';
const DENIED_MARKER: Record<Exclude<SegmentKind, 'source'>, string> = {
  value: DELETED_VALUE,
  object: DELETED_OBJECT,
  result: UNAVAILABLE_TOOL_RESULT,
};

/**
 * Evidence of the record may not be read or replayed: its Delete from Brief was accepted, or its account is being
 * deleted. `record` and `account` are SQL expressions.
 */
export function evidenceDeniedSql(record: string, account: string): string {
  return `(((${record}) GLOB 'teams:*' AND NOT EXISTS(SELECT 1 FROM teams_visible_citations tc WHERE tc.record_id=${record})) OR EXISTS(SELECT 1 FROM source_record_lifecycle dl WHERE dl.record_id=${record} AND dl.state='deleted-from-brief')
    OR EXISTS(SELECT 1 FROM source_connections dc WHERE dc.account_id=${account} AND dc.phase='deleting'))`;
}

/** A record's sent text, coverage and metadata as one tool sent it. */
export interface SentEvidence {
  entry: SourceEntry;
  sentAs: 'snippet' | 'whole';
  /** The retained version the tool read, when its read carried provenance. */
  version?: SourceVersionRef | null | undefined;
}

const recordIdOf = (entry: SourceEntry): string => entry.reference?.recordId ?? entry.contentId;

/** The sanitized metadata of a sent entry, without its body or attachment facts (stored beside it). */
function metadataOf(e: SourceEntry): Record<string, unknown> {
  return {
    title: e.title,
    timestamp: e.timestamp,
    ...(e.allDay ? { allDay: true } : {}),
    threadId: e.threadId,
    bodyStatus: e.bodyStatus,
    deepLink: e.deepLink,
    participants: e.participants,
    metadataLines: e.metadataLines,
    topics: e.topics,
    ...(e.place ? { place: e.place } : {}),
    ...(e.bodyFormat ? { bodyFormat: e.bodyFormat } : {}),
  };
}
function attachmentsOf(e: SourceEntry): Record<string, unknown> {
  return {
    ...(e.attachmentSummary ? { attachmentSummary: e.attachmentSummary } : {}),
    ...(e.attachmentFacts ? { attachmentFacts: e.attachmentFacts } : {}),
  };
}

/** Store (or share) one exact representation of a version; returns its ID. */
function upsertRepresentation(
  db: Db,
  versionId: string,
  rep: {
    sentAs: 'snippet' | 'whole';
    bodyStatus: string | null;
    text: string;
    metadata: Record<string, unknown>;
    attachments: Record<string, unknown>;
  },
  now: number,
): string {
  const metadataJson = canonical(rep.metadata);
  const attachmentsJson = canonical(rep.attachments);
  const digest = fingerprint([rep.sentAs, rep.bodyStatus, rep.text, metadataJson, attachmentsJson]);
  stmt(
    db,
    `INSERT OR IGNORE INTO source_evidence_representations(id,version_id,sent_as,body_status,text,metadata_json,attachments_json,digest,created_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(randomUUID(), versionId, rep.sentAs, rep.bodyStatus, rep.text, metadataJson, attachmentsJson, digest, now);
  return (
    stmt(db, 'SELECT id FROM source_evidence_representations WHERE version_id=? AND digest=?').get(
      versionId,
      digest,
    ) as {
      id: string;
    }
  ).id;
}

function toolCallOwner(db: Db, toolCallId: string): { chat_id: string; message_id: string } {
  const call = stmt(db, 'SELECT chat_id,message_id FROM chat_tool_calls WHERE id=?').get(toolCallId) as
    { chat_id: string; message_id: string } | undefined;
  requireSource(call, 'unknown-tool-call');
  return call;
}

const epochOf = (db: Db, recordId: string): number => getSourceLifecycle(db, recordId)?.epoch ?? 0;

/**
 * Bind what one tool call sent of one record to its source-owned version: the exact sanitized text, coverage,
 * metadata and attachment facts become (or share) a representation of `ref`'s version, and the call is associated
 * with it. Returns the opaque representation ID. Runs inside the caller's transaction; refuses a purged record
 * (`record-purged`) and a reference that names no version of that record (`unknown-source-version`).
 */
export function captureSourceEvidence(
  db: Db,
  args: {
    toolCallId: string;
    ref: SourceVersionRef;
    sentAs: 'snippet' | 'whole';
    sentText: string;
    sentMetadata: SourceEntry;
  },
  now: number = Date.now(),
): string {
  requireSource(db.inTransaction, 'evidence-transaction-required');
  requireSource(!isRecordPurged(db, args.ref.recordId), 'record-purged');
  const owner = toolCallOwner(db, args.toolCallId);
  requireSource(
    stmt(db, 'SELECT 1 FROM source_record_versions WHERE id=? AND record_id=? AND source_revision=?').get(
      args.ref.versionId,
      args.ref.recordId,
      args.ref.sourceRevision,
    ),
    'unknown-source-version',
  );
  const representationId = upsertRepresentation(
    db,
    args.ref.versionId,
    {
      sentAs: args.sentAs,
      bodyStatus: args.sentMetadata.bodyStatus,
      text: args.sentText,
      metadata: metadataOf(args.sentMetadata),
      attachments: attachmentsOf(args.sentMetadata),
    },
    now,
  );
  stmt(
    db,
    `INSERT INTO ask_source_version_refs(id,chat_id,message_id,tool_call_id,record_id,version_id,representation_id,epoch,created_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    owner.chat_id,
    owner.message_id,
    args.toolCallId,
    args.ref.recordId,
    args.ref.versionId,
    representationId,
    epochOf(db, args.ref.recordId),
    now,
  );
  return representationId;
}

/** The call sent a record whose Delete from Brief was already accepted: a content-free association only. */
function recordDeniedAssociation(db: Db, toolCallId: string, recordId: string, now: number): void {
  const owner = toolCallOwner(db, toolCallId);
  stmt(
    db,
    `INSERT INTO ask_source_version_refs(id,chat_id,message_id,tool_call_id,record_id,version_id,representation_id,epoch,created_at)
     VALUES(?,?,?,?,?,NULL,NULL,?,?)`,
  ).run(randomUUID(), owner.chat_id, owner.message_id, toolCallId, recordId, epochOf(db, recordId), now);
}

interface VersionRow {
  id: string;
  record_id: string;
  source_revision: number;
}
const refOf = (row: VersionRow): SourceVersionRef => ({
  recordId: row.record_id,
  versionId: row.id,
  sourceRevision: row.source_revision,
});

/**
 * The record's evidence may not be captured: purged, or its account is being deleted, or Brief no longer holds it
 * (plan section 6). The last closes the window after a tool read in which its account's Delete FINISHED: the registry
 * keeps only a tombstone, every version and lifecycle row is gone and the account is idle again, so neither check above
 * holds; a delayed completion must not mint a `sent-evidence` version for it. A record retained Deleted at source is
 * still held. A record the registry never knew (only test fixtures send one: every tool reads registry records) keeps
 * the entry's own account.
 */
function captureDenied(
  db: Db,
  recordId: string,
  record: { state: string; account_id: string } | undefined,
  accountId: string | null,
): boolean {
  if (
    recordId.startsWith('teams:') &&
    !db.prepare('SELECT 1 FROM teams_visible_citations WHERE record_id=?').get(recordId)
  )
    return true;
  if (isRecordPurged(db, recordId)) return true;
  if (record && record.state !== 'live' && getSourceLifecycle(db, recordId)?.state !== 'deleted-at-source') return true;
  return (
    accountId !== null &&
    stmt(db, "SELECT 1 FROM source_connections WHERE account_id=? AND phase='deleting'").get(accountId) !== undefined
  );
}

/**
 * The `sent-evidence` version of the record at `revision`: the owner of evidence sent at a revision no acquired
 * version holds. No StoredSource; never the record's current version.
 */
function sentEvidenceVersion(
  db: Db,
  recordId: string,
  revision: number,
  owner: { accountId: string | null; source: SourceKind; nativeKey: string | null },
  now: number,
): SourceVersionRef {
  const existing = stmt(
    db,
    `SELECT id,record_id,source_revision FROM source_record_versions
     WHERE record_id=? AND source_revision=? AND provenance='sent-evidence' ORDER BY seq DESC LIMIT 1`,
  ).get(recordId, revision) as VersionRow | undefined;
  if (existing) return refOf(existing);
  const id = randomUUID();
  stmt(
    db,
    `INSERT INTO source_record_versions(id,record_id,account_id,source,native_key,seq,source_revision,provenance,codec_version,content_digest,value_json,captured_at)
     VALUES(?,?,?,?,?,?,?,'sent-evidence',?,'sent-evidence',NULL,?)`,
  ).run(
    id,
    recordId,
    owner.accountId,
    owner.source,
    owner.nativeKey,
    nextVersionSeq(db, recordId),
    revision,
    SOURCE_VERSION_CODEC,
    now,
  );
  return { recordId, versionId: id, sourceRevision: revision };
}

/**
 * The retained version that owns what was sent of this record (see the module comment), or null when the record's
 * Delete from Brief was accepted, its account is being deleted or its account's Delete finished (`captureDenied`).
 */
export function resolveSentVersion(db: Db, sent: SentEvidence, now: number): SourceVersionRef | null {
  const entry = sent.entry;
  const recordId = recordIdOf(entry);
  const record = getSourceRecord(db, recordId);
  const account = record?.account_id ?? entry.reference?.accountId ?? null;
  if (captureDenied(db, recordId, record, account)) return null;
  if (sent.version && sent.version.recordId === recordId) {
    const row = stmt(db, 'SELECT id,record_id,source_revision FROM source_record_versions WHERE id=?').get(
      sent.version.versionId,
    ) as VersionRow | undefined;
    if (row && row.record_id === recordId) return refOf(row);
  }
  const revision = entry.sentRevision ?? 0;
  // Exactly the revision sent, first: provenance binds the version actually sent.
  const atRevision = stmt(
    db,
    `SELECT id,record_id,source_revision FROM source_record_versions
     WHERE record_id=? AND source_revision=? AND value_json IS NOT NULL ORDER BY seq DESC LIMIT 1`,
  ).get(recordId, revision) as VersionRow | undefined;
  if (atRevision) return refOf(atRevision);
  // A record Deleted at source is read from its retained version, at the registry's later revision.
  if (getSourceLifecycle(db, recordId)?.state === 'deleted-at-source') {
    const retained = getCurrentSourceVersion(db, recordId);
    if (retained) return retained;
  }
  return sentEvidenceVersion(
    db,
    recordId,
    revision,
    { accountId: account, source: (record?.kind ?? entry.source) as SourceKind, nativeKey: record?.native_key ?? null },
    now,
  );
}

/**
 * The version that owns a record-derived value the call reported (an owner that is not a sent record): the record's
 * current version, else its newest acquired one, else its `sent-evidence` version at the registry revision. Null
 * when the record is purged, its account is being deleted, or Brief does not know it.
 */
function resolveOwnerVersion(db: Db, recordId: string, now: number): SourceVersionRef | null {
  const record = getSourceRecord(db, recordId);
  if (captureDenied(db, recordId, record, record?.account_id ?? null)) return null;
  const current = getCurrentSourceVersion(db, recordId);
  if (current) return current;
  const acquired = stmt(
    db,
    `SELECT id,record_id,source_revision FROM source_record_versions
     WHERE record_id=? AND value_json IS NOT NULL ORDER BY seq DESC LIMIT 1`,
  ).get(recordId) as VersionRow | undefined;
  if (acquired) return refOf(acquired);
  if (!record) return null;
  return sentEvidenceVersion(
    db,
    recordId,
    record.revision,
    { accountId: record.account_id, source: record.kind, nativeKey: record.native_key },
    now,
  );
}

// ─── Manifests ──────────────────────────────────────────────────────────────

export type ResultSegment = { kind: 'text'; text: string } | { kind: SegmentKind; owners: string[]; text: string };

const pathKey = (path: ReadonlyArray<string | number>): string => JSON.stringify(path);

/**
 * The result split into exact text and source-owned segments: each object whose `id` is a sent record (owned by
 * that record, and by the owners of any derived value inside it), and each derived value `owners` names by path.
 * Null when it is not the JSON the server produces or a sent record has no object of its own in it. Concatenating
 * the segments gives the result exactly.
 */
export function segmentToolResult(
  resultText: string,
  recordIds: ReadonlySet<string>,
  owners: readonly SegmentOwners[] = [],
): ResultSegment[] | null {
  let data: unknown;
  try {
    data = JSON.parse(resultText);
  } catch {
    return null;
  }
  if (JSON.stringify(data) !== resultText) return null;
  const byPath = new Map<string, string[]>();
  for (const o of owners) if (o.recordIds.length) byPath.set(pathKey(o.path), [...new Set(o.recordIds)]);
  const within = (path: ReadonlyArray<string | number>): string[] => {
    const prefix = pathKey(path).slice(0, -1);
    const out: string[] = [];
    for (const [key, ids] of byPath) if (key === `${prefix}]` || key.startsWith(`${prefix},`)) out.push(...ids);
    return out;
  };
  const out: ResultSegment[] = [];
  const found = new Set<string>();
  let buffer = '';
  const flush = (): void => {
    if (buffer) out.push({ kind: 'text', text: buffer });
    buffer = '';
  };
  const emit = (value: unknown, path: Array<string | number>): void => {
    const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
    const id = isObject ? (value as Record<string, unknown>)['id'] : undefined;
    if (typeof id === 'string' && recordIds.has(id)) {
      flush();
      out.push({ kind: 'source', owners: [...new Set([id, ...within(path)])], text: JSON.stringify(value) });
      found.add(id);
      return;
    }
    const derived = byPath.get(pathKey(path));
    if (derived) {
      flush();
      const kind = value !== null && typeof value === 'object' ? 'object' : 'value';
      out.push({ kind, owners: [...new Set([...derived, ...within(path)])], text: JSON.stringify(value) });
      return;
    }
    if (Array.isArray(value)) {
      buffer += '[';
      value.forEach((item, i) => {
        if (i) buffer += ',';
        emit(item, [...path, i]);
      });
      buffer += ']';
      return;
    }
    if (isObject) {
      buffer += '{';
      Object.entries(value as Record<string, unknown>).forEach(([key, item], i) => {
        if (i) buffer += ',';
        buffer += `${JSON.stringify(key)}:`;
        emit(item, [...path, key]);
      });
      buffer += '}';
      return;
    }
    buffer += JSON.stringify(value);
  };
  emit(data, []);
  flush();
  if (out.map((s) => s.text).join('') !== resultText) return null;
  for (const id of recordIds) if (!found.has(id)) return null;
  return out;
}

/**
 * A finished call's evidence (inside `finishToolCall`'s transaction, which is the one completion owner): each
 * distinct sent record (whole preferred) is bound to its source version, or recorded content-free when its Delete
 * from Brief was accepted meanwhile, and the result is stored as its manifest with every segment's owners. Returns
 * each sent record's version (null: denied).
 */
export function recordToolEvidence(
  db: Db,
  args: { toolCallId: string; resultText: string; sent: readonly SentEvidence[]; owners?: readonly SegmentOwners[] },
  now: number,
): Map<string, SourceVersionRef | null> {
  const byRecord = new Map<string, SentEvidence>();
  for (const s of args.sent) {
    const id = recordIdOf(s.entry);
    const prev = byRecord.get(id);
    if (!prev || (prev.sentAs === 'snippet' && s.sentAs === 'whole')) byRecord.set(id, s);
  }
  const versions = new Map<string, SourceVersionRef | null>();
  for (const [id, s] of byRecord) {
    const ref = resolveSentVersion(db, s, now);
    versions.set(id, ref);
    if (ref)
      captureSourceEvidence(
        db,
        { toolCallId: args.toolCallId, ref, sentAs: s.sentAs, sentText: s.entry.bodyMd, sentMetadata: s.entry },
        now,
      );
    else recordDeniedAssociation(db, args.toolCallId, id, now);
  }
  const versionOf = (recordId: string): SourceVersionRef | null => {
    if (!versions.has(recordId)) versions.set(recordId, resolveOwnerVersion(db, recordId, now));
    return versions.get(recordId)!;
  };
  writeResultManifest(
    db,
    {
      toolCallId: args.toolCallId,
      resultText: args.resultText,
      recordIds: new Set(byRecord.keys()),
      owners: args.owners ?? [],
      versionOf,
      sentOf: (recordId) => {
        const sent = byRecord.get(recordId);
        return sent ? { sentAs: sent.sentAs, bodyStatus: sent.entry.bodyStatus } : undefined;
      },
    },
    now,
  );
  return versions;
}

/**
 * Store a result as its ordered manifest (replacing any): exact non-source text segments, and one source-owned
 * segment per record object or record-derived value, its representation under its first owner's version and every
 * owner listed. A result that cannot be separated by record is one `result` segment owned by every record it may
 * hold. An owner whose `versionOf` is null (its evidence denied) leaves the segment without text, and an unseparable
 * result with such an owner is stored only as the unavailable marker. Returns each source segment's representation
 * by its first owner (null: stored without text).
 */
function writeResultManifest(
  db: Db,
  args: {
    toolCallId: string;
    resultText: string;
    recordIds: ReadonlySet<string>;
    owners: readonly SegmentOwners[];
    versionOf: (recordId: string) => SourceVersionRef | null;
    sentOf: (recordId: string) => { sentAs: 'snippet' | 'whole'; bodyStatus: string | null } | undefined;
    /** False: never split by record (a legacy result whose record-derived values have no reported owners). */
    separable?: boolean;
  },
  now: number,
): Map<string, string | null> {
  const stored = new Map<string, string | null>();
  stmt(db, 'DELETE FROM ask_tool_result_manifests WHERE tool_call_id=?').run(args.toolCallId);
  const insert = stmt(
    db,
    'INSERT INTO ask_tool_result_manifests(tool_call_id,segment,kind,text,record_id,representation_id) VALUES(?,?,?,?,?,?)',
  );
  const insertOwner = stmt(
    db,
    'INSERT OR IGNORE INTO ask_tool_result_segment_owners(tool_call_id,segment,record_id) VALUES(?,?,?)',
  );
  const writeSource = (i: number, kind: SegmentKind, segmentOwners: readonly string[], text: string): void => {
    const refs = segmentOwners.map(args.versionOf);
    // Any owner already denied: the segment is stored without text (it reads Deleted from Brief at once).
    const primary = refs.every((r) => r !== null) ? refs[0]! : null;
    const sent = args.sentOf(segmentOwners[0]!);
    const representation = primary
      ? upsertRepresentation(
          db,
          primary.versionId,
          {
            sentAs: sent?.sentAs ?? 'whole',
            bodyStatus: sent?.bodyStatus ?? null,
            text,
            // The owner set is part of the digest: a shared representation always has the same owners.
            metadata: { segment: kind, owners: [...segmentOwners].sort() },
            attachments: {},
          },
          now,
        )
      : null;
    insert.run(args.toolCallId, i, kind, null, segmentOwners[0]!, representation);
    for (const owner of segmentOwners) insertOwner.run(args.toolCallId, i, owner);
    if (!stored.has(segmentOwners[0]!) || kind === 'source') stored.set(segmentOwners[0]!, representation);
  };
  const segments = args.separable === false ? null : segmentToolResult(args.resultText, args.recordIds, args.owners);
  if (segments) {
    segments.forEach((s, i) => {
      if (s.kind === 'text') insert.run(args.toolCallId, i, 'text', s.text, null, null);
      else writeSource(i, s.kind, s.owners, s.text);
    });
    return stored;
  }
  // Cannot be separated by record: the whole result is one segment owned by every record it may hold.
  const all = [...new Set([...args.recordIds, ...args.owners.flatMap((o) => o.recordIds)])];
  if (!all.length) insert.run(args.toolCallId, 0, 'text', args.resultText, null, null);
  else if (all.some((id) => args.versionOf(id) === null))
    insert.run(args.toolCallId, 0, 'text', UNAVAILABLE_TOOL_RESULT, null, null);
  else writeSource(0, 'result', all, args.resultText);
  return stored;
}

/** Point a saved copy at the call whose representation it now shows (a snippet upgraded to whole moves it). */
export function linkContextItemEvidence(db: Db, itemId: string, toolCallId: string, recordId: string): void {
  stmt(db, 'UPDATE ask_source_version_refs SET context_item_id=NULL WHERE context_item_id=?').run(itemId);
  stmt(db, 'UPDATE ask_source_version_refs SET context_item_id=? WHERE tool_call_id=? AND record_id=?').run(
    itemId,
    toolCallId,
    recordId,
  );
}

// ─── Materialization ────────────────────────────────────────────────────────

export interface MaterializedToolResult {
  text: string;
  recordIds: string[];
  purgedRecordIds: string[];
}

interface ManifestRow {
  segment: number;
  kind: 'text' | SegmentKind;
  text: string | null;
  record_id: string | null;
  rep_text: string | null;
}

function parseIds(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Evidence of a record (by its registry account) may not be read or replayed (see `evidenceDeniedSql`). */
export function isLegacyEvidenceDenied(db: Db, recordId: string, accountId: string | null): boolean {
  return (
    (
      stmt(
        db,
        `SELECT ${evidenceDeniedSql('@record', 'COALESCE(@account,(SELECT account_id FROM source_records WHERE id=@record))')} denied`,
      ).get({ record: recordId, account: accountId }) as { denied: number }
    ).denied !== 0
  );
}

interface MeetingReplayScope {
  selection: MeetingSelection;
  ids: ReadonlySet<string>;
  withheld: ReadonlySet<string>;
}

/** A moved meeting can have a different date in its frozen evidence than in the current source row. */
function savedMeetingInPeriod(text: string, selection: MeetingSelection): boolean {
  if (selection.from === undefined && selection.to === undefined) return true;
  try {
    const saved: { date?: unknown; start?: unknown; end?: unknown } = JSON.parse(text);
    const instant = (value: unknown) =>
      typeof value !== 'string'
        ? NaN
        : /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? zonedMidnightMs(value, selection.zone)
          : Date.parse(value);
    const start = instant(saved.start ?? saved.date);
    if (!Number.isFinite(start) || (selection.to !== undefined && start >= selection.to)) return false;
    if (selection.from === undefined || start >= selection.from) return true;
    return saved.start !== undefined && instant(saved.end) > selection.from;
  } catch {
    return false;
  }
}

/**
 * A stored tool call's result as it may be read and replayed now: its manifest with every denied segment replaced
 * by its content-free marker, or a legacy `result_text` read through under the same boundary (wholly unavailable
 * once any record it sent is denied). `text` is null for a call that never finished.
 */
export function materializeToolCall(
  db: Db,
  row: { id: string; result_text: string | null; record_ids_json: string },
  purpose: 'display' | 'replay' = 'display',
  meetings?: MeetingReplayScope,
): { text: string | null; recordIds: string[]; purgedRecordIds: string[] } {
  const withFiles = (text: string | null): string | null =>
    text === null ? null : materializeFileMarkers(db, row.id, text);
  const replay = purpose === 'replay';
  const recordIds = parseIds(row.record_ids_json);
  if (!hasSourceEvidenceStore(db))
    return {
      text: withFiles(recordIds.some((id) => meetings?.ids.has(id)) ? UNAVAILABLE_TOOL_RESULT : row.result_text),
      recordIds,
      purgedRecordIds: [],
    };
  const segments = stmt(
    db,
    `SELECT m.segment,m.kind,m.text,m.record_id,r.text rep_text
     FROM ask_tool_result_manifests m
     LEFT JOIN source_evidence_representations r ON r.id=m.representation_id
     WHERE m.tool_call_id=? ORDER BY m.segment`,
  ).all(row.id) as ManifestRow[];
  if (!segments.length) {
    if (row.result_text === null) return { text: null, recordIds, purgedRecordIds: [] };
    const denied = recordIds.filter((id) => isLegacyEvidenceDenied(db, id, null));
    if (denied.length) return { text: UNAVAILABLE_TOOL_RESULT, recordIds, purgedRecordIds: denied };
    if (recordIds.some((id) => meetings?.ids.has(id)))
      return { text: UNAVAILABLE_TOOL_RESULT, recordIds, purgedRecordIds: [] };
    const lost =
      replay &&
      recordIds.some((id) => (stmt(db, `SELECT ${accessLostSql('?')} lost`).get(id) as { lost: number }).lost !== 0);
    return { text: withFiles(lost ? ACCESS_LOST_MARKER.result : row.result_text), recordIds, purgedRecordIds: [] };
  }
  const ownerRows = stmt(
    db,
    `SELECT o.segment,o.record_id,
       ${evidenceDeniedSql('o.record_id', '(SELECT account_id FROM source_records WHERE id=o.record_id)')} denied,
       ${accessLostSql('o.record_id')} lost
     FROM ask_tool_result_segment_owners o WHERE o.tool_call_id=?`,
  ).all(row.id) as Array<{ segment: number; record_id: string; denied: number; lost: number }>;
  const purged = new Set<string>();
  const parts = segments.map((s) => {
    if (s.kind === 'text') return s.text!;
    const owners = ownerRows.filter((o) => o.segment === s.segment);
    const deniedOwners = owners.filter((o) => o.denied).map((o) => o.record_id);
    if (s.rep_text !== null && !deniedOwners.length) {
      // Access lost withholds the evidence from a model request only; saved readers keep showing it.
      const lostOwner = replay ? owners.find((o) => o.lost) : undefined;
      if (!lostOwner) {
        if (
          meetings &&
          (owners.some((o) => meetings.withheld.has(o.record_id)) ||
            (s.kind === 'result' && owners.some((o) => meetings.ids.has(o.record_id))) ||
            (s.kind === 'source' &&
              s.record_id &&
              meetings.ids.has(s.record_id) &&
              !savedMeetingInPeriod(s.rep_text, meetings.selection)))
        ) {
          return s.kind === 'result' ? UNAVAILABLE_TOOL_RESULT : 'null';
        }
        return s.rep_text;
      }
      return s.kind === 'source'
        ? accessLostRecordSegment(s.record_id ?? lostOwner.record_id)
        : ACCESS_LOST_MARKER[s.kind];
    }
    // Denied (an owner's purge accepted, or its text already removed): name the owners responsible.
    for (const id of deniedOwners.length ? deniedOwners : owners.map((o) => o.record_id)) purged.add(id);
    return s.kind === 'source' ? deletedRecordSegment(s.record_id!) : DENIED_MARKER[s.kind];
  });
  return { text: withFiles(parts.join('')), recordIds, purgedRecordIds: [...purged] };
}

/** One stored call's result, materialized behind the purge boundary (saved readers, activity and replay). */
export function materializeToolResult(db: Db, toolCallId: string): MaterializedToolResult {
  const row = stmt(db, 'SELECT id,result_text,record_ids_json FROM chat_tool_calls WHERE id=?').get(toolCallId) as
    { id: string; result_text: string | null; record_ids_json: string } | undefined;
  if (!row) return { text: '', recordIds: [], purgedRecordIds: [] };
  const out = materializeToolCall(db, row);
  return { text: out.text ?? '', recordIds: out.recordIds, purgedRecordIds: out.purgedRecordIds };
}

// ─── Dispatch fencing (plan section 6) ──────────────────────────────────────

/** An evidence epoch that is no lifecycle epoch: the record's evidence is denied (`evidenceDeniedSql`). */
export const DENIED_EVIDENCE_EPOCH = -1;
/** An evidence epoch that is no lifecycle epoch: Brief no longer holds the record (unknown, or an account-Delete tombstone). */
export const GONE_EVIDENCE_EPOCH = -2;

/**
 * Each record's evidence epoch now: denied, gone, or its lifecycle epoch (0 for a live record without a lifecycle row).
 * Every transition that can change what may be replayed (Delete from Brief accepted, an account Delete starting or
 * finishing, a source deletion or restoration) changes it. One statement over the ID set.
 */
function evidenceEpochs(db: Db, recordIds: Iterable<string>): Map<string, number> {
  const ids = [...new Set(recordIds)];
  const out = new Map<string, number>();
  if (!ids.length || !hasSourceEvidenceStore(db)) return out;
  const rows = stmt(
    db,
    `SELECT j.value id,
       ${evidenceDeniedSql('j.value', 'COALESCE(r.account_id,l.account_id)')} denied,
       l.epoch epoch, l.state lifecycle, r.state registry
     FROM json_each(?) j
     LEFT JOIN source_records r ON r.id=j.value
     LEFT JOIN source_record_lifecycle l ON l.record_id=j.value`,
  ).all(JSON.stringify(ids)) as Array<{
    id: string;
    denied: number;
    epoch: number | null;
    lifecycle: string | null;
    registry: string | null;
  }>;
  for (const row of rows) {
    const held = row.registry === 'live' || row.lifecycle === 'deleted-at-source';
    out.set(row.id, row.denied ? DENIED_EVIDENCE_EPOCH : !held ? GONE_EVIDENCE_EPOCH : (row.epoch ?? 0));
  }
  return out;
}

/** Every record a stored call's replay can depend on: what it sent, every segment owner and every association. */
function callRecordIds(db: Db, row: { id: string; record_ids_json: string }): string[] {
  const ids = new Set(parseIds(row.record_ids_json));
  if (hasSourceEvidenceStore(db)) {
    const owned = stmt(
      db,
      `SELECT record_id FROM ask_tool_result_segment_owners WHERE tool_call_id=?
       UNION SELECT record_id FROM ask_source_version_refs WHERE tool_call_id=?`,
    ).all(row.id, row.id) as Array<{ record_id: string }>;
    for (const o of owned) ids.add(o.record_id);
  }
  return [...ids];
}

/**
 * Stored tool calls' results as they may be sent to a provider now, and the evidence epoch of every record those
 * results depend on, read in one snapshot (retain-deleted-source-records, design Decision 4). `results` holds each
 * finished call's materialization (`materializeToolCall`: denied segments are content-free markers, an affected legacy
 * result is wholly unavailable); a call that never finished is absent. The Ask run owner keeps `epochs` and checks
 * them with `areEvidenceEpochsCurrent` immediately before every provider request.
 */
export function materializeAskEvidence(
  db: Db,
  toolCallIds: readonly string[],
  history?: { selection: MeetingSelection; rows: ReadonlySet<string> },
): { results: ReadonlyMap<string, string>; epochs: ReadonlyMap<string, number> } {
  const results = new Map<string, string>();
  let epochs = new Map<string, number>();
  if (!toolCallIds.length) return { results, epochs };
  const read = (): void => {
    const rowOf = stmt(db, 'SELECT id,result_text,record_ids_json FROM chat_tool_calls WHERE id=?');
    const records: string[] = [];
    const rows = toolCallIds.flatMap((id) => {
      const row = rowOf.get(id) as { id: string; result_text: string | null; record_ids_json: string } | undefined;
      return row ? [row] : [];
    });
    let replayScope: MeetingReplayScope | undefined;
    if (history) {
      const ids = [
        ...new Set(rows.filter((row) => history.rows.has(row.id)).flatMap((row) => parseIds(row.record_ids_json))),
      ];
      const meetings: MeetingRow[] = [];
      for (let start = 0; start < ids.length; start += 500)
        meetings.push(...meetingRowsForIds(db, ids.slice(start, start + 500)));
      const selected = selectMeetingIds(meetings, history.selection);
      replayScope = {
        selection: history.selection,
        ids: new Set(meetings.map((m) => m.record_id)),
        withheld: new Set(meetings.filter((m) => !selected.has(m.record_id)).map((m) => m.record_id)),
      };
    }
    for (const row of rows) {
      const out = materializeToolCall(db, row, 'replay', history?.rows.has(row.id) ? replayScope : undefined);
      if (out.text !== null) results.set(row.id, out.text);
      records.push(...callRecordIds(db, row));
    }
    epochs = evidenceEpochs(db, records);
  };
  // One read snapshot: no commit between a result and the epochs it is checked against.
  if (db.inTransaction) read();
  else db.transaction(read)();
  return { results, epochs };
}

/** Whether every record's evidence epoch is unchanged since `materializeAskEvidence` read it. */
export function areEvidenceEpochsCurrent(db: Db, epochs: ReadonlyMap<string, number>): boolean {
  if (!epochs.size) return true;
  const now = evidenceEpochs(db, epochs.keys());
  for (const [id, epoch] of epochs) if (now.get(id) !== epoch) return false;
  return true;
}

// ─── Purge ──────────────────────────────────────────────────────────────────

/**
 * Delete from Brief (and account Delete) of one record's Ask evidence, in the purge owner's records-phase
 * transaction:
 *   - every representation of the record's versions, and every representation of a segment the record co-owns
 *     (a value derived from it stored under another owner's version), in every chat and branch;
 *     A result that could not be separated by record is one segment owned by every record it held: its text goes
 *     with any of them, and it reads as the content-free unavailable marker (its owners kept, so it names them);
 *   - source text that rows written before this change still hold (a saved copy's title, body and metadata; a whole
 *     legacy result that sent the record, which cannot be separated by record).
 * Associations keep the opaque record ID, so citations keep their numbering and read Deleted from Brief. Generated
 * questions and answers are never touched.
 */
export function purgeRecordEvidence(db: Db, recordId: string): void {
  if (!hasSourceEvidenceStore(db)) return;
  const owned = stmt(
    db,
    `SELECT m.tool_call_id,m.segment,m.kind,m.representation_id FROM ask_tool_result_segment_owners o
     JOIN ask_tool_result_manifests m ON m.tool_call_id=o.tool_call_id AND m.segment=o.segment
     WHERE o.record_id=?`,
  ).all(recordId) as Array<{ tool_call_id: string; segment: number; kind: string; representation_id: string | null }>;
  const dropRepresentation = stmt(db, 'DELETE FROM source_evidence_representations WHERE id=?');
  for (const segment of owned) if (segment.representation_id) dropRepresentation.run(segment.representation_id);
  stmt(
    db,
    'DELETE FROM source_evidence_representations WHERE version_id IN (SELECT id FROM source_record_versions WHERE record_id=?)',
  ).run(recordId);
  stmt(db, 'UPDATE ask_source_version_refs SET version_id=NULL,representation_id=NULL WHERE record_id=?').run(recordId);
  stmt(db, 'UPDATE ask_tool_result_manifests SET representation_id=NULL WHERE record_id=?').run(recordId);
  scrubLegacyEvidence(db, recordId);
}

/**
 * The record's id as a saved copy names it: `source_record_id`, or `content_id` for a copy with no source
 * reference. Migration 079's expression index `chat_context_items_record` answers exactly this expression.
 */
const ITEM_RECORD = 'COALESCE(source_record_id,content_id)';

/**
 * Clear the source text rows written before source-owned evidence still hold for the record: its saved copies'
 * title, date, metadata and body, and each manifest-less result that sent it (which cannot be separated by record).
 * Bounded by the record's own copies: a call that sent a record always saved a copy of it on the same answer (the
 * one completion owner, `finishToolCall`, wrote both in one transaction), so the calls are found through the copies'
 * messages (`chat_context_items_record`, then `chat_tool_calls`' message index), never by scanning every result.
 */
function scrubLegacyEvidence(db: Db, recordId: string): void {
  stmt(
    db,
    `UPDATE chat_context_items SET title=NULL,content_timestamp=0,entry_json='{}',body_snapshot=''
     WHERE ${ITEM_RECORD}=@id AND (body_snapshot<>'' OR entry_json<>'{}' OR title IS NOT NULL)`,
  ).run({ id: recordId });
  stmt(
    db,
    `UPDATE chat_tool_calls SET result_text=@marker
     WHERE message_id IN (SELECT message_id FROM chat_context_items WHERE ${ITEM_RECORD}=@id)
       AND result_text IS NOT NULL AND result_text<>@marker
       AND EXISTS(SELECT 1 FROM json_each(chat_tool_calls.record_ids_json) WHERE value=@id)
       AND NOT EXISTS(SELECT 1 FROM ask_tool_result_manifests m WHERE m.tool_call_id=chat_tool_calls.id)`,
  ).run({ id: recordId, marker: UNAVAILABLE_TOOL_RESULT });
}

// ─── Upgrade of evidence saved before source-owned versions (plan section 8; design Decision 6) ───────────────────
//
// Rows written before migration 079 hold Ask-owned copies: a saved copy's `title`, `content_timestamp`,
// `entry_json` and `body_snapshot`, and a call's raw `result_text`. The bounded upgrade
// (src/db/source/sourceVersionBackfill.ts) converts each one, in one transaction per page, into exactly the shape
// `finishToolCall` writes today: the exact text and metadata become a representation owned by a source version, the
// copy or call is associated with it, and only then are the duplicate fields cleared. Nothing is reconstructed: the
// version is the record's acquired version at exactly the revision sent, else an evidence-only version that owns
// nothing but that evidence — `legacy-historical` when Brief's registry verifies the record, its account and the
// revision sent, `legacy-unverified` when it cannot (no surviving registry row, account or revision). Neither is ever
// current, in Search or readable by a record tool; both are purged by the record's ID (Delete from Brief), and by
// their account's Delete when they name one. Evidence whose Delete from Brief was accepted, or whose account is being
// deleted, is never written: the copy keeps only its identity and reads Deleted from Brief.

/** A saved copy as the upgrade reads it. */
export interface LegacyContextItemRow {
  id: string;
  chat_id: string;
  message_id: string;
  content_id: string;
  source: string;
  title: string | null;
  content_timestamp: number;
  entry_json: string;
  body_snapshot: string;
  source_account_id: string | null;
  source_record_id: string | null;
  source_revision: number | null;
  tool_call_id: string | null;
  sent_as: string;
}
export const LEGACY_ITEM_COLUMNS = `id,chat_id,message_id,content_id,source,title,content_timestamp,entry_json,body_snapshot,
  source_account_id,source_record_id,source_revision,tool_call_id,sent_as`;

/** A tool call as the upgrade reads it. */
export interface LegacyToolCallRow {
  id: string;
  name: string;
  chat_id: string;
  message_id: string;
  result_text: string | null;
  record_ids_json: string;
}

function objectOf(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Whether a saved copy still holds Ask-owned evidence: it has no evidence association yet. */
export function isLegacyContextItem(db: Db, itemId: string): boolean {
  return !stmt(db, 'SELECT 1 FROM ask_source_version_refs WHERE context_item_id=? LIMIT 1').get(itemId);
}

/** The distinct records a call sent: what its conversion touches (the upgrade's per-transaction record budget). */
export function legacyToolCallRecords(row: Pick<LegacyToolCallRow, 'record_ids_json'>): string[] {
  return [...new Set(parseIds(row.record_ids_json))];
}

/** Whether a call still holds a raw source-bearing result: it sent records and has no manifest yet. */
export function isLegacyToolCall(db: Db, row: LegacyToolCallRow): boolean {
  return (
    row.result_text !== null &&
    parseIds(row.record_ids_json).length > 0 &&
    !stmt(db, 'SELECT 1 FROM ask_tool_result_manifests WHERE tool_call_id=? LIMIT 1').get(row.id)
  );
}

/** The evidence-only version of a legacy provenance at `revision`, shared by every copy of that identity. */
function legacyEvidenceVersion(
  db: Db,
  recordId: string,
  revision: number,
  provenance: 'legacy-historical' | 'legacy-unverified',
  owner: { accountId: string | null; source: string; nativeKey: string | null },
  now: number,
): SourceVersionRef {
  const existing = stmt(
    db,
    `SELECT id,record_id,source_revision FROM source_record_versions
     WHERE record_id=? AND source_revision=? AND provenance=? AND value_json IS NULL ORDER BY seq LIMIT 1`,
  ).get(recordId, revision, provenance) as VersionRow | undefined;
  if (existing) return refOf(existing);
  const id = randomUUID();
  stmt(
    db,
    `INSERT INTO source_record_versions(id,record_id,account_id,source,native_key,seq,source_revision,provenance,codec_version,content_digest,value_json,captured_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?)`,
  ).run(
    id,
    recordId,
    owner.accountId,
    owner.source,
    owner.nativeKey,
    nextVersionSeq(db, recordId),
    revision,
    provenance,
    SOURCE_VERSION_CODEC,
    provenance,
    now,
  );
  return { recordId, versionId: id, sourceRevision: revision };
}

const itemRecordId = (item: LegacyContextItemRow): string => item.source_record_id ?? item.content_id;

/**
 * Legacy tools whose result (as of migration 077) holds nothing record-derived outside the record objects it sent,
 * so it can be split per record: `get_record` (`records[]` each with its `id`, plus requested-but-missing ids and a
 * fixed note), `list_records` (`records[]`, a cursor, the model's own scope, fixed notes and coverage) and
 * `calendar_range` (`events[]`). Every other legacy tool reported record-derived values outside record objects with
 * no owners recorded then (`search` and `find_people` people names, matches and name suggestions; `get_contact`
 * card-derived names, addresses, shared identities and imported groups; thread names), so its result is kept as one
 * segment owned by every record it sent: wholly unavailable once any of them is purged, as before the upgrade.
 */
export const SEPARABLE_LEGACY_TOOLS: ReadonlySet<string> = new Set(['get_record', 'list_records', 'calendar_range']);

/**
 * The version that owns a legacy copy's evidence, or null when its evidence is denied (Delete from Brief accepted,
 * or its account being deleted). Never the current revision in place of the one sent.
 */
function legacyItemVersion(db: Db, item: LegacyContextItemRow, now: number): SourceVersionRef | null {
  const recordId = itemRecordId(item);
  const record = getSourceRecord(db, recordId);
  const accountId = record?.account_id ?? item.source_account_id ?? null;
  if (isLegacyEvidenceDenied(db, recordId, accountId)) return null;
  const revision = item.source_revision;
  const verified =
    record !== undefined &&
    revision !== null &&
    revision >= 1 &&
    revision <= record.revision &&
    record.kind === item.source &&
    (item.source_account_id === null || item.source_account_id === record.account_id);
  if (verified) {
    const acquired = stmt(
      db,
      `SELECT id,record_id,source_revision FROM source_record_versions
       WHERE record_id=? AND source_revision=? AND value_json IS NOT NULL ORDER BY seq DESC LIMIT 1`,
    ).get(recordId, revision) as VersionRow | undefined;
    if (acquired) return refOf(acquired);
    return legacyEvidenceVersion(
      db,
      recordId,
      revision,
      'legacy-historical',
      { accountId: record.account_id, source: record.kind, nativeKey: record.native_key },
      now,
    );
  }
  // No verifiable registry identity or revision: the copy's own historical account (never a guessed one) owns it.
  return legacyEvidenceVersion(
    db,
    recordId,
    revision !== null && revision >= 0 ? revision : 0,
    'legacy-unverified',
    { accountId, source: record?.kind ?? item.source, nativeKey: record?.native_key ?? null },
    now,
  );
}

const callExists = (db: Db, id: string | null): string | null =>
  id !== null && stmt(db, 'SELECT 1 FROM chat_tool_calls WHERE id=?').get(id) ? id : null;

/**
 * Convert one legacy saved copy (inside the upgrade's page transaction): its exact text, metadata and attachment
 * facts become a representation of the owning version (`legacyItemVersion`), the copy is associated with it, and
 * then its Ask-owned columns are cleared. Denied evidence is associated content-free and cleared. Idempotent: a copy
 * that already has an association is left alone. Returns whether it converted the copy.
 */
export function convertLegacyContextItem(db: Db, item: LegacyContextItemRow, now: number): boolean {
  if (!isLegacyContextItem(db, item.id)) return false;
  const recordId = itemRecordId(item);
  const ref = legacyItemVersion(db, item, now);
  let representation: string | null = null;
  if (ref) {
    const { attachmentSummary, attachmentFacts, timestampMissing, ...rest } = objectOf(item.entry_json);
    representation = upsertRepresentation(
      db,
      ref.versionId,
      {
        sentAs: item.sent_as === 'snippet' ? 'snippet' : 'whole',
        bodyStatus: typeof rest['bodyStatus'] === 'string' ? rest['bodyStatus'] : null,
        text: item.body_snapshot,
        metadata: { ...rest, title: item.title, timestamp: timestampMissing === true ? null : item.content_timestamp },
        // Absent facts stay absent: an older copy never claims its record had no attachments.
        attachments: {
          ...(attachmentSummary !== undefined ? { attachmentSummary } : {}),
          ...(attachmentFacts !== undefined ? { attachmentFacts } : {}),
        },
      },
      now,
    );
  }
  // The association commits before the duplicate fields are cleared, in the same transaction.
  stmt(
    db,
    `INSERT INTO ask_source_version_refs(id,chat_id,message_id,context_item_id,tool_call_id,record_id,version_id,representation_id,epoch,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    item.chat_id,
    item.message_id,
    item.id,
    callExists(db, item.tool_call_id),
    recordId,
    ref?.versionId ?? null,
    representation,
    epochOf(db, recordId),
    now,
  );
  stmt(
    db,
    "UPDATE chat_context_items SET title=NULL,content_timestamp=0,entry_json='{}',body_snapshot='' WHERE id=?",
  ).run(item.id);
  return true;
}

/** The version a legacy call's record is bound to: its copy's on the same answer, else unverified legacy evidence. */
function legacyCallVersion(db: Db, call: LegacyToolCallRow, recordId: string, now: number): SourceVersionRef | null {
  const record = getSourceRecord(db, recordId);
  const item = stmt(
    db,
    `SELECT ${LEGACY_ITEM_COLUMNS} FROM chat_context_items WHERE message_id=? AND ${ITEM_RECORD}=? LIMIT 1`,
  ).get(call.message_id, recordId) as LegacyContextItemRow | undefined;
  if (isLegacyEvidenceDenied(db, recordId, record?.account_id ?? item?.source_account_id ?? null)) return null;
  const bound = stmt(
    db,
    `SELECT v.id,v.record_id,v.source_revision FROM ask_source_version_refs r
     JOIN source_record_versions v ON v.id=r.version_id
     WHERE r.record_id=@record AND (r.tool_call_id=@call
       OR r.context_item_id IN (SELECT id FROM chat_context_items WHERE message_id=@message AND ${ITEM_RECORD}=@record))
     ORDER BY r.tool_call_id=@call DESC LIMIT 1`,
  ).get({ record: recordId, call: call.id, message: call.message_id }) as VersionRow | undefined;
  if (bound) return refOf(bound);
  if (item) return legacyItemVersion(db, item, now);
  return legacyEvidenceVersion(
    db,
    recordId,
    0,
    'legacy-unverified',
    { accountId: record?.account_id ?? null, source: record?.kind ?? 'unknown', nativeKey: record?.native_key ?? null },
    now,
  );
}

/**
 * Convert one legacy call's raw result (inside the upgrade's page transaction) into the manifest `finishToolCall`
 * writes today: the result of a tool in `SEPARABLE_LEGACY_TOOLS` that is JSON of record objects is split by record,
 * so purging one record later replaces only its object; any other result becomes one segment owned by every record it
 * sent, wholly unavailable once any of them is purged. A legacy call that sent no records is not converted: no owner
 * of its record-derived text (a thread name, a count group's name) can be attributed (design Decision 6). Denied records' text is never stored. The call is associated with each
 * record's version, then `result_text` is cleared. Idempotent: a call with a manifest is left alone. Returns
 * whether it converted the call.
 */
export function convertLegacyToolCall(db: Db, call: LegacyToolCallRow, now: number): boolean {
  if (!isLegacyToolCall(db, call)) return false;
  const recordIds = legacyToolCallRecords(call);
  const versions = new Map<string, SourceVersionRef | null>();
  const versionOf = (recordId: string): SourceVersionRef | null => {
    if (!versions.has(recordId)) versions.set(recordId, legacyCallVersion(db, call, recordId, now));
    return versions.get(recordId)!;
  };
  const sentAs = stmt(db, `SELECT sent_as FROM chat_context_items WHERE message_id=? AND ${ITEM_RECORD}=? LIMIT 1`);
  const resultText = call.result_text!;
  const stored =
    resultText === UNAVAILABLE_TOOL_RESULT
      ? (() => {
          // Already redacted by a purge before the upgrade: nothing source-owned is left to bind.
          stmt(db, 'DELETE FROM ask_tool_result_manifests WHERE tool_call_id=?').run(call.id);
          stmt(
            db,
            "INSERT INTO ask_tool_result_manifests(tool_call_id,segment,kind,text,record_id,representation_id) VALUES(?,0,'text',?,NULL,NULL)",
          ).run(call.id, resultText);
          return new Map<string, string | null>();
        })()
      : writeResultManifest(
          db,
          {
            toolCallId: call.id,
            resultText,
            recordIds: new Set(recordIds),
            owners: [],
            versionOf,
            separable: SEPARABLE_LEGACY_TOOLS.has(call.name),
            sentOf: (recordId) => {
              const row = sentAs.get(call.message_id, recordId) as { sent_as: string } | undefined;
              return row ? { sentAs: row.sent_as === 'snippet' ? 'snippet' : 'whole', bodyStatus: null } : undefined;
            },
          },
          now,
        );
  const hasRef = stmt(db, 'SELECT 1 FROM ask_source_version_refs WHERE tool_call_id=? AND record_id=? LIMIT 1');
  for (const recordId of recordIds) {
    if (hasRef.get(call.id, recordId)) continue;
    const ref = versions.has(recordId) ? versions.get(recordId)! : versionOf(recordId);
    stmt(
      db,
      `INSERT INTO ask_source_version_refs(id,chat_id,message_id,tool_call_id,record_id,version_id,representation_id,epoch,created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      randomUUID(),
      call.chat_id,
      call.message_id,
      call.id,
      recordId,
      ref?.versionId ?? null,
      ref ? (stored.get(recordId) ?? null) : null,
      epochOf(db, recordId),
      now,
    );
  }
  stmt(db, 'UPDATE chat_tool_calls SET result_text=NULL WHERE id=?').run(call.id);
  return true;
}

/**
 * Account Delete's page for evidence saved before source-owned versions that is still unconverted (in the purge
 * owner's quiesced account Delete): every record an unconverted copy of the account names has its legacy evidence
 * cleared (`scrubLegacyEvidence`, with its representations and segments), and each such copy is associated
 * content-free so it reads Deleted from Brief and the upgrade never converts it. Up to `limit` records; 0 when none
 * remain. Converted legacy evidence is a version of the account, which the account's version page purges.
 */
export function purgeAccountLegacyEvidencePage(
  db: Db,
  accountId: string,
  limit: number,
  now: number = Date.now(),
): number {
  if (!hasSourceEvidenceStore(db)) return 0;
  const records = (
    stmt(
      db,
      `SELECT DISTINCT ${ITEM_RECORD} record_id FROM chat_context_items i
       WHERE i.reference_kind='source' AND i.source_account_id=?
         AND NOT EXISTS(SELECT 1 FROM ask_source_version_refs r WHERE r.context_item_id=i.id)
       LIMIT ?`,
    ).all(accountId, limit) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
  for (const recordId of records) {
    purgeRecordEvidence(db, recordId);
    for (const item of stmt(
      db,
      `SELECT ${LEGACY_ITEM_COLUMNS} FROM chat_context_items i WHERE ${ITEM_RECORD}=?
         AND NOT EXISTS(SELECT 1 FROM ask_source_version_refs r WHERE r.context_item_id=i.id)`,
    ).all(recordId) as LegacyContextItemRow[])
      stmt(
        db,
        `INSERT INTO ask_source_version_refs(id,chat_id,message_id,context_item_id,tool_call_id,record_id,version_id,representation_id,epoch,created_at)
         VALUES(?,?,?,?,?,?,NULL,NULL,?,?)`,
      ).run(
        randomUUID(),
        item.chat_id,
        item.message_id,
        item.id,
        callExists(db, item.tool_call_id),
        recordId,
        epochOf(db, recordId),
        now,
      );
  }
  return records.length;
}

/** Whether account Delete still has unconverted legacy evidence of the account to clear (`records-remain`). */
export function accountHoldsLegacyEvidence(db: Db, accountId: string): boolean {
  if (!hasSourceEvidenceStore(db)) return false;
  return !!stmt(
    db,
    `SELECT 1 FROM chat_context_items i WHERE i.reference_kind='source' AND i.source_account_id=?
       AND NOT EXISTS(SELECT 1 FROM ask_source_version_refs r WHERE r.context_item_id=i.id) LIMIT 1`,
  ).get(accountId);
}
