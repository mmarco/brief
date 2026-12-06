/**
 * Delete from Brief (retain-deleted-source-records, design Decision 5): the one local purge owner.
 *
 *   preview (reader) ─▶ accept (main, one small transaction)
 *     lifecycle Deleted from Brief at epoch+1 + registry tombstone + projection queued
 *     + identity suppression + durable purge job                     ── every read and capture is fenced here
 *   ─▶ purge pages (backfill worker, ≤ 50 records per transaction)
 *     typed rows and children (repository.remove), every retained version and representation,
 *     record relations, file-cleanup receipts for each Brief-owned copy (including copies an older version owns),
 *     helper-cache receipts
 *   ─▶ files (main: each source's existing file journal) and media (main: the record's derived outputs, its
 *      `media:<source>` receipt added at acceptance and confirmed by `confirmRecordMediaCleanup`)
 *   ─▶ settle receipts ─▶ complete
 *
 * Completion is a storage assertion: a job is complete only when every receipt is done, that is every queued owned
 * file has left its source's cleanup journal and no Brief-owned helper store still holds the record. A failed file
 * removal fails the job (Retry); a helper store keeps the job pending with the named reason `helper-cache-retained`
 * until its helper confirms the message's local erase (`confirmHelperCacheErase`, erase-helper-cached-records) or the
 * store is retired by its own lifecycle (Disconnect release). Only
 * content-free identifiers and status remain: the lifecycle row (state, epoch, purge state), the registry tombstone
 * (opaque ID and native key), the job and its receipts (owner names and opaque IDs, never a path) and the
 * suppression digest.
 *
 * Account Delete reaches the same owner page by page (`purgeAccountRetainedPage`, from
 * `removeSourceRecordsPage`): every live and every retained record of the account, its Ask evidence saved before
 * retained versions that the bounded upgrade has not converted yet, all its versions (converted legacy evidence
 * included) and lifecycle rows. It creates no per-record suppression (a later explicit reconnect imports fresh
 * content); an individual suppression and the content-free Deleted from Brief status survive it.
 *
 * Ask evidence (plan section 5): every exact evidence representation and replay segment of the record, in every chat
 * and branch, plus source text that rows written before source-owned evidence still hold, is purged by
 * `purgeRecordEvidence` (src/db/ask/sourceEvidence.ts) inside the same records-phase transaction; generated questions
 * and answers are never touched.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { forgetEmailRecords } from '../email-original/emailOriginal';
import { fingerprint } from '../../source/fingerprint';
import { requireSource, type SourceKind } from '../../source/contract';
import type {
  PurgePageResult,
  RecordDeletePreview,
  RecordPurgeJob,
  RecordPurgeProgress,
} from '../../shared/web/sourceLifecycle';
import { getSourceConnection, sourceAccountKey } from './sourceAccounts';
import { getSourceRecord, putSourceRecord, type SourceRecord } from './sourceRecords';
import { enqueueProjection } from './sourceProjection';
import type { SourceRepository } from './sourceRepository';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import {
  getSourceLifecycle,
  hasRetainedVersionStore,
  markDeletedFromBrief,
  setRecordPurgeState,
  suppressSourceIdentity,
} from './sourceLifecycle';
import { removeContactNameSuggestionEvidenceForRecords } from '../contacts/contactNameSuggestions';
import { SOURCE_FILE_STAGING_PREFIX } from '../../shared/node/sourceFileName';
import { suppressionAliases } from '../../source/sourceDeletion';
import { accountHoldsLegacyEvidence, purgeAccountLegacyEvidencePage, purgeRecordEvidence } from '../ask/sourceEvidence';
import { RECORD_FILE_OWNERS, dropVersionAttachmentCopies, versionAttachmentCopies } from './sourceRecordFiles';
import { whatsappSendUnsettledFor } from '../whatsapp/whatsappSendUnsettled';
import { removeRecordStars } from '../stars/messageStarLifecycle';
import { deleteReactionRequestsOfRecord } from '../reactions/reactionRequests';
import { removePriorityAnswersOfRecord } from '../inbox/priorityAnswers';

/** A staging file's name carries this prefix: it is not an owned copy the preview counts. */
const SOURCE_STAGING_MARK = '/' + SOURCE_FILE_STAGING_PREFIX;

/** Purge and migration transactions process at most this many records. */
export const PURGE_PAGE_LIMIT = 50;

/** Brief-owned copies of a source's attachments: each source's existing file-journal owner (static table names). */
const OWNED_FILES = RECORD_FILE_OWNERS;

/**
 * Every source's Brief-owned helper cache, and whether it holds record content. The helpers' own stores that Brief
 * creates and owns (WhatsApp's wacli store, Slack's slacrawl store) hold synced messages; their receipt is done once
 * the helper confirms a message's local erase (`helperEraseTarget`), or when the store binding is retired by the
 * account's existing release path. The rest keep no record-bearing cache Brief owns: they read the user's own store in
 * place or call the provider's API directly.
 */
export const PURGE_HELPER_CACHES: Record<
  SourceKind,
  { kind: 'helper-store'; table: 'whatsapp_stores' | 'slack_accounts' } | { kind: 'none'; why: string }
> = {
  whatsapp: { kind: 'helper-store', table: 'whatsapp_stores' },
  slack: { kind: 'helper-store', table: 'slack_accounts' },
  gmail: { kind: 'none', why: 'gog reads Gmail through the API; its home holds configuration, no messages' },
  'google-calendar': { kind: 'none', why: 'Calendar API, no helper cache' },
  'google-contacts': { kind: 'none', why: 'People API, no helper cache' },
  'google-drive': { kind: 'none', why: 'Drive API, metadata only, previews never persisted' },
  'outlook-mail': { kind: 'none', why: 'Graph API, no helper cache' },
  imessage: { kind: 'none', why: "imsg reads the user's own Messages store in place" },
  'apple-mail': { kind: 'none', why: "reads the user's own Mail store in place" },
  'apple-notes': { kind: 'none', why: "reads the user's own NoteStore in place" },
  'apple-contacts': { kind: 'none', why: 'Contacts framework, no cache' },
  'apple-calendar': { kind: 'none', why: 'EventKit, no cache' },
  obsidian: { kind: 'none', why: "reads the user's vault in place" },
};

export type RecordPurgeState = 'pending' | 'running' | 'failed' | 'complete';
export interface RecordPurgeOptions {
  /**
   * No transfer can be running (boot replay before acquisition starts, or a quiesced account Delete): a transfer
   * row left mid-publication by an ended process does not hold the records phase back.
   */
  inFlightAbandoned?: boolean;
}
export type RecordPurgePhase = 'records' | 'files' | 'complete';
/** A purge job's honest status: content-free (IDs, state, a fixed error code). */
export interface RecordPurgeStatus {
  jobId: string;
  recordId: string | null;
  accountId: string | null;
  source: SourceKind;
  status: RecordPurgeState;
  phase: RecordPurgePhase;
  errorCode: 'file-cleanup-pending' | 'file-cleanup-failed' | 'helper-cache-retained' | null;
}
interface JobRow {
  id: string;
  record_id: string | null;
  account_id: string | null;
  source: SourceKind;
  epoch: number;
  status: RecordPurgeState;
  phase: RecordPurgePhase;
  error_code: RecordPurgeStatus['errorCode'];
}
const job = (db: Db, id: string): JobRow | undefined =>
  stmt(
    db,
    'SELECT id,record_id,account_id,source,epoch,status,phase,error_code FROM source_record_purges WHERE id=?',
  ).get(id) as JobRow | undefined;
const statusOf = (row: JobRow): RecordPurgeStatus => ({
  jobId: row.id,
  recordId: row.record_id,
  accountId: row.account_id,
  source: row.source,
  status: row.status,
  phase: row.phase,
  errorCode: row.error_code,
});
const repositoryOf = (source: SourceKind): SourceRepository => RETRIEVAL_REPOSITORIES[source];

/**
 * Per-record descriptors a source keeps outside its typed record rows (static table names): Obsidian's vault walk
 * list holds the note's vault path, which is its title.
 */
const RECORD_DESCRIPTOR_TABLES: Partial<Record<SourceKind, readonly string[]>> = { obsidian: ['obsidian_files'] };

/**
 * The record's Brief-owned file paths, read before its rows cascade away: each job's published copy and staging
 * file, each copy an older retained version owns (`source_version_attachment_copies`), and each durable filename
 * reservation of its attachments (the name a transfer links to, and its staging token). Also the attachment IDs whose
 * reservations go once the files are gone.
 */
function ownedFiles(
  db: Db,
  source: SourceKind,
  recordId: string,
): { paths: Array<{ account_id: string; path: string }>; attachments: string[] } {
  const owner = OWNED_FILES[source];
  if (!owner) return { paths: [], attachments: [] };
  const jobs = stmt(
    db,
    `SELECT j.account_id,j.relative_path,j.temp_path FROM ${owner.jobs} j JOIN ${owner.attachments} a ON a.id=j.attachment_id
     WHERE a.record_id=?`,
  ).all(recordId) as Array<{ account_id: string; relative_path: string | null; temp_path: string | null }>;
  // Copies an older retained version owns (a replaced or dropped attachment), and their attachments' reservations.
  const versioned = versionAttachmentCopies(db, recordId);
  const names = stmt(
    db,
    `SELECT n.account_id,n.attachment_id,n.basename,n.token FROM source_file_names n
     WHERE n.source=? AND (n.attachment_id IN (SELECT id FROM ${owner.attachments} WHERE record_id=?)
       OR n.attachment_id IN (SELECT attachment_id FROM source_version_attachment_copies WHERE record_id=?))`,
  ).all(source, recordId, recordId) as Array<{
    account_id: string;
    attachment_id: string;
    basename: string;
    token: string;
  }>;
  const paths = new Map<string, { account_id: string; path: string }>();
  const add = (account_id: string, path: string | null): void => {
    // Only a path inside the account's own directory is a Brief-owned copy (a relocation token is not a path).
    if (path && path.startsWith(account_id + '/')) paths.set(`${account_id}\0${path}`, { account_id, path });
  };
  for (const j of jobs) {
    add(j.account_id, j.relative_path);
    add(j.account_id, j.temp_path);
  }
  for (const v of versioned) add(v.account_id, v.relative_path);
  for (const n of names) {
    add(n.account_id, `${n.account_id}/${n.basename}`);
    add(n.account_id, n.token);
  }
  const attachments = (
    stmt(db, `SELECT id FROM ${owner.attachments} WHERE record_id=?`).all(recordId) as Array<{ id: string }>
  ).map((a) => a.id);
  return {
    paths: [...paths.values()],
    attachments: [...new Set([...attachments, ...names.map((n) => n.attachment_id)])],
  };
}

/**
 * A transfer of one of the record's attachments is still in flight. Acceptance fenced it (it can no longer name,
 * prepare, publish or finish), and its fail or release journals its staging and named paths into this purge's
 * receipts (`sourceFileJobs`). One that prepared publication before acceptance may still link its copy. Until it
 * has stopped, the records phase journals nothing, so no copy can appear after its path was cleaned.
 */
function transferInFlight(db: Db, source: SourceKind, recordId: string): boolean {
  const owner = OWNED_FILES[source];
  return (
    !!owner &&
    !!stmt(
      db,
      `SELECT 1 FROM ${owner.jobs} j JOIN ${owner.attachments} a ON a.id=j.attachment_id WHERE a.record_id=? AND j.state=? LIMIT 1`,
    ).get(recordId, owner.active)
  );
}

/**
 * The Brief-owned copies the record's versions hold now, as the preview counts them: each transfer's published copy
 * (its job settled as held) and each copy an older version owns. A filename reservation, a staging file and the path
 * of a transfer still running are not copies (a reservation outlives a removed or never-finished file), so none is
 * counted. Sorted, so the token can bind them.
 */
function heldCopies(db: Db, source: SourceKind, recordId: string): string[] {
  const owner = OWNED_FILES[source];
  if (!owner) return [];
  const published = stmt(
    db,
    `SELECT j.account_id,j.relative_path FROM ${owner.jobs} j JOIN ${owner.attachments} a ON a.id=j.attachment_id
     WHERE a.record_id=? AND j.state=? AND j.relative_path IS NOT NULL`,
  ).all(recordId, owner.done) as Array<{ account_id: string; relative_path: string }>;
  const held = new Set<string>();
  for (const copy of [...published, ...versionAttachmentCopies(db, recordId)])
    if (copy.relative_path.startsWith(copy.account_id + '/') && !copy.relative_path.includes(SOURCE_STAGING_MARK))
      held.add(`${copy.account_id}\0${copy.relative_path}`);
  return [...held].sort();
}

/** What a Delete from Brief would remove, and the token its acceptance must present. Null: nothing to delete. */
function deletionScope(
  db: Db,
  recordId: string,
): {
  token: string;
  record: SourceRecord | undefined;
  versions: Array<{ id: string; source: SourceKind; account_id: string | null; acquired: number }>;
  copies: string[];
} | null {
  if (!hasRetainedVersionStore(db)) return null;
  const lifecycle = getSourceLifecycle(db, recordId);
  if (!lifecycle || lifecycle.state === 'deleted-from-brief') return null;
  const record = getSourceRecord(db, recordId);
  const versions = stmt(
    db,
    'SELECT id,source,account_id,(value_json IS NOT NULL) acquired FROM source_record_versions WHERE record_id=? ORDER BY seq',
  ).all(recordId) as Array<{ id: string; source: SourceKind; account_id: string | null; acquired: number }>;
  if (!record && !versions.length) return null;
  const copies = heldCopies(db, record?.kind ?? versions[0]!.source, recordId);
  // The copies are part of the scope: a download that lands after the preview asks for a refreshed confirmation.
  const token = fingerprint([
    recordId,
    lifecycle.state,
    lifecycle.epoch,
    record?.state ?? null,
    record?.revision ?? null,
    versions.map((v) => v.id),
    copies,
  ]);
  return { token, record, versions, copies };
}

/**
 * The readonly preview of one record's Delete from Brief: its scope (retained versions, Ask evidence versions and the
 * Brief-owned copies held now) and a token that any change to it (a new version, a lifecycle transition, a registry
 * revision, a copy landing or leaving) invalidates. Null when the record is unknown or already Deleted from Brief.
 */
export function previewRecordDeletion(db: Db, recordId: string): RecordDeletePreview | null {
  const scope = deletionScope(db, recordId);
  if (!scope) return null;
  const source = scope.record?.kind ?? scope.versions[0]!.source;
  const accountId = scope.record?.account_id ?? scope.versions.find((v) => v.account_id)?.account_id ?? null;
  const account = accountId
    ? (stmt(db, 'SELECT label,account_key FROM source_accounts WHERE id=?').get(accountId) as
        { label: string | null; account_key: string } | undefined)
    : undefined;
  const acquired = scope.versions.filter((v) => v.acquired === 1).length;
  return {
    recordId,
    token: scope.token,
    versionCount: acquired,
    evidenceCount: scope.versions.length - acquired,
    ownedFileCount: scope.copies.length,
    source,
    accountLabel: account ? (account.label ?? account.account_key) : null,
  };
}

/** The newest Delete from Brief job of one record, as the window shows its cleanup. Null when it has none. */
export function recordPurgeProgress(db: Db, recordId: string): RecordPurgeProgress | null {
  if (!hasRetainedVersionStore(db)) return null;
  const row = stmt(
    db,
    'SELECT id,source,status,error_code FROM source_record_purges WHERE record_id=? ORDER BY accepted_at DESC,rowid DESC LIMIT 1',
  ).get(recordId) as
    { id: string; source: string; status: RecordPurgeState; error_code: RecordPurgeStatus['errorCode'] } | undefined;
  if (!row) return null;
  const progress: RecordPurgeProgress = {
    jobId: row.id,
    source: row.source,
    status: row.status,
    errorCode: row.error_code,
  };
  if (row.error_code === 'helper-cache-retained') {
    const target = helperEraseTarget(db, row.id);
    progress.helperCleanup = !target
      ? 'at-disconnect'
      : target.source === 'whatsapp' && whatsappSendUnsettledFor(db, target.accountId, target.messageId)
        ? 'waiting-for-send'
        : 'erasing';
  }
  return progress;
}

/**
 * Accept Delete from Brief in one small transaction (main): the record is Deleted from Brief at the next epoch, the
 * registry tombstones it at the next revision with its projection queued (Search documents and Contact parties are
 * withdrawn by their owners), its verified identity is suppressed, its stars are removed and the durable purge job is
 * written. From the
 * commit on, nothing reads, captures, replays or recreates its content. A changed record (stale token) is refused
 * with nothing written.
 */
export function acceptRecordDeletion(
  db: Db,
  preview: Pick<RecordDeletePreview, 'recordId' | 'token'>,
  now: number,
): RecordPurgeJob {
  const run = (): RecordPurgeJob => {
    const scope = deletionScope(db, preview.recordId);
    requireSource(scope && scope.token === preview.token, 'stale-delete-preview');
    const { record } = scope;
    const source = record?.kind ?? scope.versions[0]!.source;
    const accountId = record?.account_id ?? scope.versions[0]!.account_id;
    const epoch = markDeletedFromBrief(db, { id: preview.recordId, source, accountId }, now);
    // Its exact-message star and record-keyed Brief mail star go with it (message-stars D9), with no provider write.
    removeRecordStars(db, preview.recordId);
    // Its reaction requests in every state (add-emoji-reactions-and-picker D1): a writer's late settle finds no row.
    deleteReactionRequestsOfRecord(db, preview.recordId);
    // Its last open and image uses too: its cached images expire at the next cleanup (native-email-rendering D8).
    forgetEmailRecords(db, [preview.recordId]);
    // Its priority answers (add-inbox-priorities D5): the tombstone below keeps the registry row, so no cascade fires.
    // That tombstone write moves the account's attention revision, so open Inbox lists regroup.
    removePriorityAnswersOfRecord(db, preview.recordId);
    if (record) {
      const tombstone: SourceRecord = {
        ...record,
        state: 'deleted',
        revision: record.revision + 1,
        input_hash: '',
        payload_hash: '',
        normalization_version: 0,
      };
      putSourceRecord(db, tombstone);
      enqueueProjection(db, tombstone, getSourceConnection(db, record.account_id).generation);
      // Only a verified identity is suppressed: the registry's own account key and native key.
      const accountKey = sourceAccountKey(db, record.account_id);
      if (accountKey !== undefined) {
        suppressSourceIdentity(db, record.kind, accountKey, record.native_key, now);
        // A source whose native key a later walk re-mints (Obsidian) is also suppressed by its alias.
        const held = repositoryOf(record.kind).readStored(db, record);
        for (const alias of held ? suppressionAliases(held.payload) : [])
          suppressSourceIdentity(db, record.kind, accountKey, alias, now);
      }
    }
    const id = randomUUID();
    stmt(
      db,
      `INSERT INTO source_record_purges(id,record_id,account_id,source,epoch,status,phase,accepted_at,updated_at)
       VALUES(?,?,?,?,?,'pending','records',?,?)`,
    ).run(id, preview.recordId, accountId, source, epoch, now, now);
    return { id, recordId: preview.recordId, epoch };
  };
  return db.inTransaction ? run() : db.transaction(run).immediate();
}

/**
 * Remove every retained version of these records (representations cascade; Ask references keep their opaque
 * record ID with a NULL version, so citations read Deleted from Brief) and their non-purged lifecycle rows.
 */
function dropRetainedRecords(db: Db, recordIds: readonly string[], keepLifecycle: boolean): void {
  // Version-owned copies are journaled into their source's cleanup first: a version never goes before its copies.
  dropVersionAttachmentCopies(db, recordIds);
  for (const id of recordIds) {
    purgeRecordEvidence(db, id);
    stmt(db, 'DELETE FROM source_record_versions WHERE record_id=?').run(id);
    if (!keepLifecycle)
      stmt(db, "DELETE FROM source_record_lifecycle WHERE record_id=? AND state<>'deleted-from-brief'").run(id);
  }
  removeContactNameSuggestionEvidenceForRecords(db, recordIds);
}

function addReceipt(db: Db, jobId: string, owner: string, itemId: string, now: number): void {
  stmt(
    db,
    `INSERT INTO source_record_purge_receipts(purge_id,owner,item_id,state,updated_at) VALUES(?,?,?,'pending',?)
     ON CONFLICT(purge_id,owner,item_id) DO NOTHING`,
  ).run(jobId, owner, itemId, now);
}

/**
 * The records phase of one job: typed storage, descriptors, owned-file journal entries, versions, relations and
 * receipts. False (nothing written) while a transfer of the record may still link a copy, unless the caller knows
 * no transfer can run (boot replay before acquisition, a quiesced account Delete).
 */
function purgeRecordStorage(db: Db, row: JobRow, now: number, inFlightAbandoned: boolean): boolean {
  const recordId = row.record_id!;
  const record = getSourceRecord(db, recordId);
  if (record) {
    if (!inFlightAbandoned && transferInFlight(db, record.kind, recordId)) return false;
    const files = ownedFiles(db, record.kind, recordId);
    repositoryOf(record.kind).remove(db, record);
    for (const table of RECORD_DESCRIPTOR_TABLES[record.kind] ?? [])
      stmt(db, `DELETE FROM ${table} WHERE account_id=? AND record_id=?`).run(record.account_id, recordId);
    const owner = OWNED_FILES[record.kind];
    if (owner) {
      for (const attachment of files.attachments) addReceipt(db, row.id, `names:${record.kind}`, attachment, now);
      for (const file of files.paths) {
        // The repository queued the path; make sure of it (a path is never lost), then keep its journal row's ID.
        stmt(db, `INSERT OR IGNORE INTO ${owner.cleanup}(id,account_id,relative_path) VALUES(?,?,?)`).run(
          randomUUID(),
          file.account_id,
          file.path,
        );
        const queued = stmt(db, `SELECT id FROM ${owner.cleanup} WHERE account_id=? AND relative_path=?`).get(
          file.account_id,
          file.path,
        ) as { id: string };
        addReceipt(db, row.id, `files:${record.kind}`, queued.id, now);
      }
    }
    const cache = PURGE_HELPER_CACHES[record.kind];
    if (cache.kind === 'helper-store') {
      const store = stmt(db, `SELECT store_id FROM ${cache.table} WHERE account_id=?`).get(record.account_id) as
        { store_id: string } | undefined;
      if (store) addReceipt(db, row.id, `helper-store:${record.kind}`, store.store_id, now);
    }
  }
  dropRetainedRecords(db, [recordId], true);
  return true;
}

/** Settle the job's receipts against their owners' durable state and set the job's honest status. */
function settle(db: Db, row: JobRow, now: number): 'pending' | 'failed' | 'complete' {
  const receipts = stmt(db, 'SELECT owner,item_id,state FROM source_record_purge_receipts WHERE purge_id=?').all(
    row.id,
  ) as Array<{
    owner: string;
    item_id: string;
    state: string;
  }>;
  let failed = false;
  let filesPending = false;
  let helperPending = false;
  // Derived media outputs (main's cache) do not hold filename reservations back, but the job is not complete.
  let mediaPending = false;
  // Filename reservations go last, once every copy they name is gone (cleanup reads them to spare a stranger's file).
  const order = (owner: string): number => (owner.startsWith('names:') ? 1 : 0);
  for (const r of [...receipts].sort((a, b) => order(a.owner) - order(b.owner))) {
    if (r.state === 'done') continue;
    let next: 'done' | 'pending' | 'failed';
    const [kind, source] = r.owner.split(':') as [string, SourceKind];
    if (kind === 'files') {
      const queued = stmt(db, `SELECT error_code FROM ${OWNED_FILES[source]!.cleanup} WHERE id=?`).get(r.item_id) as
        { error_code: string | null } | undefined;
      next = !queued ? 'done' : queued.error_code ? 'failed' : 'pending';
    } else if (kind === 'media') {
      // Main's media owner confirms its derived outputs are gone (`confirmRecordMediaCleanup`); nothing else does.
      next = 'pending';
    } else if (kind === 'names') {
      if (failed || filesPending) next = 'pending';
      else {
        stmt(db, 'DELETE FROM source_file_names WHERE source=? AND attachment_id=?').run(source, r.item_id);
        next = 'done';
      }
    } else {
      const cache = PURGE_HELPER_CACHES[source];
      requireSource(cache.kind === 'helper-store', 'unknown-purge-receipt');
      next = stmt(db, `SELECT 1 FROM ${cache.table} WHERE store_id=?`).get(r.item_id) ? 'pending' : 'done';
    }
    if (next !== r.state)
      stmt(
        db,
        'UPDATE source_record_purge_receipts SET state=?,updated_at=? WHERE purge_id=? AND owner=? AND item_id=?',
      ).run(next, now, row.id, r.owner, r.item_id);
    if (next === 'failed') failed = true;
    else if (next === 'pending') {
      if (kind === 'files' || kind === 'names') filesPending = true;
      else if (kind === 'media') mediaPending = true;
      else helperPending = true;
    }
  }
  const status = failed ? 'failed' : filesPending || mediaPending || helperPending ? 'pending' : 'complete';
  const code = failed
    ? 'file-cleanup-failed'
    : filesPending || mediaPending
      ? 'file-cleanup-pending'
      : helperPending
        ? 'helper-cache-retained'
        : null;
  stmt(
    db,
    `UPDATE source_record_purges SET status=?,phase=?,error_code=?,updated_at=?,completed_at=CASE WHEN ?='complete' THEN ? ELSE NULL END
     WHERE id=?`,
  ).run(status, status === 'complete' ? 'complete' : 'files', code, now, status, now, row.id);
  if (row.record_id) setRecordPurgeState(db, row.record_id, status, now);
  return status;
}

/**
 * One bounded step of a purge job (backfill worker), in one transaction of at most `limit` records (1–50). The
 * records phase removes the record's typed storage, versions and relations and journals its owned files; later
 * steps settle the cleanup receipts. Idempotent: a step after a crash resumes from the durable phase, and a step
 * of a complete job changes nothing.
 */
export function purgeSourceRecordsPage(
  db: Db,
  jobId: string,
  limit: number,
  options: RecordPurgeOptions = {},
  now: number = Date.now(),
): PurgePageResult {
  requireSource(Number.isInteger(limit) && limit >= 1 && limit <= PURGE_PAGE_LIMIT, 'invalid-purge-page-limit');
  return db
    .transaction((): PurgePageResult => {
      const row = job(db, jobId);
      requireSource(row, 'unknown-purge-job');
      if (row.status === 'complete') return { processed: 0, done: true };
      // Account-wide deletion runs through account retention's own journal (`purgeAccountRetainedPage`).
      requireSource(row.record_id !== null, 'unsupported-purge-scope');
      let processed = 0;
      if (row.phase === 'records') {
        if (!purgeRecordStorage(db, row, now, options.inFlightAbandoned ?? false)) {
          stmt(
            db,
            "UPDATE source_record_purges SET status='pending',error_code='file-cleanup-pending',updated_at=? WHERE id=?",
          ).run(now, row.id);
          return { processed: 0, done: false };
        }
        stmt(db, "UPDATE source_record_purges SET phase='files',processed=processed+1,updated_at=? WHERE id=?").run(
          now,
          row.id,
        );
        processed = 1;
      }
      return { processed, done: settle(db, row, now) === 'complete' };
    })
    .immediate();
}

/** Run a job's pages until it completes or waits on file or helper cleanup (the backfill worker's request). */
export function runRecordPurgePages(
  db: Db,
  jobId: string,
  options: RecordPurgeOptions = {},
  now: () => number = Date.now,
): RecordPurgeStatus {
  for (;;) {
    const page = purgeSourceRecordsPage(db, jobId, PURGE_PAGE_LIMIT, options, now());
    if (page.done || page.processed === 0) break;
  }
  return recordPurgeStatus(db, jobId)!;
}

export function recordPurgeStatus(db: Db, jobId: string): RecordPurgeStatus | null {
  const row = job(db, jobId);
  return row ? statusOf(row) : null;
}

/** Jobs not yet complete (boot resumes them). */
export function openRecordPurges(db: Db): RecordPurgeStatus[] {
  if (!hasRetainedVersionStore(db)) return [];
  return (
    stmt(
      db,
      "SELECT id,record_id,account_id,source,epoch,status,phase,error_code FROM source_record_purges WHERE status<>'complete' ORDER BY accepted_at,id",
    ).all() as JobRow[]
  ).map(statusOf);
}

/** Retry carries only the job identity: a failed job and its failed receipts go back to pending. */
export function retryRecordPurge(db: Db, jobId: string, now: number = Date.now()): RecordPurgeStatus | null {
  db.transaction(() => {
    const row = job(db, jobId);
    if (!row || row.status !== 'failed') return;
    stmt(db, "UPDATE source_record_purges SET status='pending',error_code=NULL,updated_at=? WHERE id=?").run(
      now,
      jobId,
    );
    stmt(
      db,
      "UPDATE source_record_purge_receipts SET state='pending',updated_at=? WHERE purge_id=? AND state='failed'",
    ).run(now, jobId);
    if (row.record_id) setRecordPurgeState(db, row.record_id, 'pending', now);
  }).immediate();
  return recordPurgeStatus(db, jobId);
}

/** Account Delete's records: also the registry-deleted ones Brief retains, every version and lifecycle row. */
export function dropAccountRecordVersions(db: Db, records: readonly SourceRecord[]): void {
  if (hasRetainedVersionStore(db))
    dropRetainedRecords(
      db,
      records.map((r) => r.id),
      false,
    );
}

/**
 * One page of account Delete after its live records are gone: records retained Deleted at source (typed rows and
 * owned files through the repository, registry next revision with projection queued so Search and Contact outputs
 * are withdrawn), then any remaining version and lifecycle row of the account. At most `limit` records; 0 when
 * nothing of the account is retained. The individually purged records keep their content-free status.
 */
export function purgeAccountRetainedPage(
  db: Db,
  repository: SourceRepository,
  accountId: string,
  generation: number,
  limit: number,
  now: number = Date.now(),
): number {
  if (!hasRetainedVersionStore(db)) return 0;
  const n = Math.min(PURGE_PAGE_LIMIT, Math.max(1, limit));
  // Records whose own Delete from Brief has not run its records phase yet: the same owner purges them here (the
  // account is quiesced), and finish settles their jobs.
  const accepted = stmt(
    db,
    `SELECT id,record_id,account_id,source,epoch,status,phase,error_code FROM source_record_purges
     WHERE account_id=? AND record_id IS NOT NULL AND phase='records' AND status<>'complete' ORDER BY id LIMIT ?`,
  ).all(accountId, n) as JobRow[];
  if (accepted.length) {
    for (const row of accepted) {
      purgeRecordStorage(db, row, now, true);
      stmt(db, "UPDATE source_record_purges SET phase='files',processed=processed+1,updated_at=? WHERE id=?").run(
        now,
        row.id,
      );
      settle(db, row, now);
    }
    return accepted.length;
  }
  const retained = (
    stmt(
      db,
      // Records retained Deleted at source or Access lost (complete-uat-ws05-search-drive): typed rows, read text and files.
      "SELECT record_id FROM source_record_lifecycle WHERE account_id=? AND state IN ('deleted-at-source','access-lost') ORDER BY record_id LIMIT ?",
    ).all(accountId, n) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
  if (retained.length) {
    for (const id of retained) {
      const record = getSourceRecord(db, id);
      if (!record) continue;
      repository.remove(db, record);
      const next: SourceRecord = {
        ...record,
        state: 'deleted',
        revision: record.revision + 1,
        input_hash: '',
        payload_hash: '',
        normalization_version: 0,
      };
      putSourceRecord(db, next);
      enqueueProjection(db, next, generation);
    }
    dropRetainedRecords(db, retained, false);
    forgetEmailRecords(db, retained);
    return retained.length;
  }
  // Ask evidence of the account saved before retained versions and not yet converted by the bounded upgrade (its
  // records may have left the registry long ago): cleared here, so no read-through survives the account.
  const legacy = purgeAccountLegacyEvidencePage(db, accountId, n, now);
  if (legacy) return legacy;
  const versioned = (
    stmt(db, 'SELECT DISTINCT record_id FROM source_record_versions WHERE account_id=? ORDER BY record_id LIMIT ?').all(
      accountId,
      n,
    ) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
  if (versioned.length) {
    dropRetainedRecords(db, versioned, false);
    return versioned.length;
  }
  const rows = (
    stmt(
      db,
      "SELECT record_id FROM source_record_lifecycle WHERE account_id=? AND state<>'deleted-from-brief' ORDER BY record_id LIMIT ?",
    ).all(accountId, n) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
  dropRetainedRecords(db, rows, false);
  return rows.length;
}

/** Whether account Delete still has retained data of the account to purge (`records-remain`). */
export function accountRetainsRecords(db: Db, accountId: string): boolean {
  if (!hasRetainedVersionStore(db)) return false;
  if (accountHoldsLegacyEvidence(db, accountId)) return true;
  return !!stmt(
    db,
    `SELECT 1 FROM source_record_lifecycle WHERE account_id=? AND state<>'deleted-from-brief'
     UNION ALL SELECT 1 FROM source_record_versions WHERE account_id=?
     UNION ALL SELECT 1 FROM source_record_purges WHERE account_id=? AND record_id IS NOT NULL AND phase='records'
       AND status<>'complete'
     LIMIT 1`,
  ).get(accountId, accountId, accountId);
}

/**
 * Account Delete finishing (its files are gone and its helper store released): settle the account's individual
 * Delete from Brief jobs against the same durable owner state, so they complete with it or report what remains.
 */
export function settleAccountRecordPurges(db: Db, accountId: string, now: number = Date.now()): void {
  if (!hasRetainedVersionStore(db)) return;
  for (const row of stmt(
    db,
    `SELECT id,record_id,account_id,source,epoch,status,phase,error_code FROM source_record_purges
     WHERE account_id=? AND record_id IS NOT NULL AND phase='files' AND status<>'complete'`,
  ).all(accountId) as JobRow[]) {
    // Account Delete removed the account's whole media partition (derived outputs) before its records went.
    stmt(
      db,
      "UPDATE source_record_purge_receipts SET state='done',updated_at=? WHERE purge_id=? AND owner LIKE 'media:%' AND state<>'done'",
    ).run(now, row.id);
    settle(db, row, now);
  }
}

/**
 * The message a pending helper-store receipt still waits on (erase-helper-cached-records): the account's helper erases
 * it from its own store and reports that nothing of it remains, and `confirmHelperCacheErase` then marks the receipt
 * done. The identity comes from the registry tombstone purge keeps (content-free native key), so the receipt itself
 * stays an owner name and a store ID. Null when nothing is left to erase: no pending receipt, the store was released
 * (its release settles the receipt), or the record is not a message (a Slack profile card, which the helper re-reads
 * from Slack on every check).
 */
export type HelperEraseTarget =
  | { source: 'whatsapp'; jobId: string; accountId: string; storeId: string; chatJid: string; messageId: string }
  | {
      source: 'slack';
      jobId: string;
      accountId: string;
      storeId: string;
      teamId: string;
      conversationId: string;
      ts: string;
    };
export function helperEraseTarget(db: Db, jobId: string): HelperEraseTarget | null {
  const row = job(db, jobId);
  if (!row || row.status === 'complete' || !row.record_id || !row.account_id) return null;
  const cache = PURGE_HELPER_CACHES[row.source];
  if (cache.kind !== 'helper-store') return null;
  const receipt = stmt(
    db,
    "SELECT item_id FROM source_record_purge_receipts WHERE purge_id=? AND owner=? AND state='pending'",
  ).get(row.id, `helper-store:${row.source}`) as { item_id: string } | undefined;
  if (!receipt) return null;
  const native = (
    stmt(db, 'SELECT native_key FROM source_records WHERE id=?').get(row.record_id) as
      { native_key: string } | undefined
  )?.native_key;
  if (!native) return null;
  const base = { jobId: row.id, accountId: row.account_id, storeId: receipt.item_id };
  if (row.source === 'whatsapp') {
    if (!stmt(db, 'SELECT 1 FROM whatsapp_stores WHERE store_id=?').get(receipt.item_id)) return null;
    let key: unknown;
    try {
      key = JSON.parse(native);
    } catch {
      return null;
    }
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== 'string' || typeof key[1] !== 'string')
      return null;
    if (!key[0] || !key[1]) return null;
    return { source: 'whatsapp', ...base, chatJid: key[0], messageId: key[1] };
  }
  if (row.source === 'slack') {
    const store = stmt(db, 'SELECT team_id FROM slack_accounts WHERE store_id=?').get(receipt.item_id) as
      { team_id: string } | undefined;
    // `message:<conversation>:<ts>` (src/source/payloads/slack.ts); a profile card's key starts `profile:`.
    const message = /^message:([^:]+):([^:]+)$/.exec(native);
    if (!store || !message) return null;
    return { source: 'slack', ...base, teamId: store.team_id, conversationId: message[1]!, ts: message[2]! };
  }
  return null;
}

/**
 * The account's helper erased the record's message from its store and re-read it: nothing of it remains, and the
 * helper suppresses its identity against later acquisition. The receipt is done (for that store only) and the next
 * page settles the job. Returns whether a receipt changed.
 */
export function confirmHelperCacheErase(db: Db, jobId: string, storeId: string, now: number): boolean {
  const row = job(db, jobId);
  if (!row) return false;
  return (
    stmt(
      db,
      "UPDATE source_record_purge_receipts SET state='done',updated_at=? WHERE purge_id=? AND owner=? AND item_id=? AND state<>'done'",
    ).run(now, jobId, `helper-store:${row.source}`, storeId).changes > 0
  );
}

/**
 * A pending receipt main's acceptance adds to the job in its own transaction (main's media owner holds the record's
 * derived outputs: conversions, thumbnails, the account cache's entries). An owner name and an opaque item ID only.
 */
export function addRecordPurgeReceipt(db: Db, jobId: string, owner: string, itemId: string, now: number): void {
  addReceipt(db, jobId, owner, itemId, now);
}

/**
 * Main's media owner removed the record's derived outputs (after revoking every grant, conversion and window): its
 * receipt is done, and the next page settles the job. Returns whether a receipt changed.
 */
export function confirmRecordMediaCleanup(db: Db, jobId: string, now: number): boolean {
  return (
    stmt(
      db,
      "UPDATE source_record_purge_receipts SET state='done',updated_at=? WHERE purge_id=? AND owner LIKE 'media:%' AND state<>'done'",
    ).run(now, jobId).changes > 0
  );
}
