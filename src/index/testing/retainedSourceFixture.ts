/**
 * Test-only (retain-deleted-source-records): one source account in a temporary
 * profile, driven through the real SourceIngestion, the source's production
 * repository and `fixturePayload`. It simulates no lifecycle rule: deliveries
 * and deletion proofs are the envelopes each source's acquisition sends
 * (an upsert, an explicit `delete`, WhatsApp's helper tombstone, Obsidian's
 * republished missing note, Apple Contacts' authoritative complete snapshot),
 * and every answer is read back through the db owners.
 *
 * Later tasks extend this helper only with the pipeline adapters the plan names
 * (projection drain, Search, active ids, local purge). Task 3's adapters are the
 * production owners: the search index and Contact projectors (`drainProjection`),
 * global Search over the real engine and people resolver (`search`), and the
 * real active views (`activeIds`: Inbox and Unread lists, Contact histories and
 * current card recognition for the account).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../../db/source/sourceAccounts';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { listInboxSource } from '../../db/source/sourceInspection';
import { isInboxSource } from '../../db/inbox/inboxMembership';
import { getContactForSourceCard, listContactInteractions } from '../../db/contacts/contactRelations';
import { ragIndexing, stepRagIndex } from '../../db/rag/indexer';
import { runRagSearch } from '../../db/rag/search';
import { contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { searchCurrentSources } from '../../db/search';
import { getSourceLifecycle } from '../../db/source/sourceLifecycle';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from '../../db/source/sourceRecordPurge';
import { getCurrentSourceVersion, readSourceVersion } from '../../db/source/sourceVersions';
import { bindAppleNotesAccount } from '../../db/apple/appleNotes';
import { recordChatUnreadStart } from '../../db/inbox/chatUnreadStarts';
import { deletedWhatsappPayload } from '../../connectors/whatsapp/source-mapper';
import { fingerprint } from '../../source/fingerprint';
import type {
  SourceEnvelope,
  SourceKind,
  SourceMutation,
  SourcePayload,
  WhatsappDeletionReason,
} from '../../source/contract';
import type { SourceLifecycleStatus, SourceVersionRef } from '../../shared/web/sourceLifecycle';
import { SourceIngestion } from '../sourceIngestion';
import type { NormalizedContent } from '../../shared/node/contentNormalization';
import { fixturePayload } from './sourceFixture';

export interface RetentionFixture {
  readonly db: Db;
  readonly source: SourceKind;
  readonly accountId: string;
  /** Deliver `text` as the record's acquired content; returns the record's current retained version. */
  deliver(key: string, text: string): SourceVersionRef;
  /** Send the source's own authoritative deletion evidence for `key`. */
  proveDeletion(key: string, reason?: string): void;
  /** Deliver a raw upsert or delete exactly as given (stale history, folder moves, cancellations). */
  send(mutations: SourceMutation[]): void;
  /** The payload the fixture last delivered for `key` (for building a source's own variant of it). */
  payload(key: string): SourcePayload;
  recordId(key: string): string;
  status(recordId: string): SourceLifecycleStatus | null;
  /** A retained version's sanitized body (a Drive file's description: Drive keeps metadata only). */
  versionText(ref: SourceVersionRef): string | null;
  versionCount(recordId: string): number;
  /** Run the search index and Contact projectors until no work is pending (both production owners). */
  drainProjection(): Promise<void>;
  /**
   * Delete from Brief through the real owners: preview, acceptance, the bounded purge pages, then the projectors
   * drain. The fixture's records have no Brief-owned files or helper store, so the job must complete here.
   */
  purge(ref: SourceVersionRef): Promise<void>;
  /** Global Search for `text` (the real engine, lexical: no embedding model in tests), each hit with its provenance. */
  search(
    text: string,
  ): Promise<Array<{ id: string; version: SourceVersionRef | null; sourceStatus: SourceLifecycleStatus }>>;
  /**
   * The account's records the real active views show: the Inbox and Unread lists (Inbox sources), every Contact's
   * history (conversation recency) and current card recognition. Sorted. (Chat threads and Today have no fixture
   * source that reaches them.)
   */
  activeIds(): string[];
  reopen(): void;
  close(): void;
}

/** The Mac's region the fixture's Contact projection and Search read phone numbers in. */
const REGION = 'US';

export interface RetentionFixtureOptions {
  now?: () => number;
  /** An earlier normalizer and its version, to hold records as an older build stored them (a normalization sweep). */
  normalization?: { version: number; normalize: (payload: SourcePayload) => NormalizedContent };
}

/** The account key the source's fixture payload names, so source-bound repositories accept it. */
function accountKeyOf(source: SourceKind): string {
  const p = fixturePayload('a', source) as { accountKey?: unknown };
  return typeof p.accountKey === 'string' ? p.accountKey : 'fixture';
}

function withText(p: SourcePayload, text: string): SourcePayload {
  // Drive keeps metadata only: its acquired text is the file's description.
  if (p.source === 'google-drive') return { ...p, description: text };
  return { ...p, body: text, bodyStatus: 'ok' } as SourcePayload;
}

export function createRetentionFixture(
  source: SourceKind = 'gmail',
  options: RetentionFixtureOptions = {},
): RetentionFixture {
  const now = options.now ?? Date.now;
  const dir = mkdtempSync(join(tmpdir(), 'brief-retention-'));
  const path = join(dir, 'brief.db');
  const repo = RETRIEVAL_REPOSITORIES[source];
  let db = open(path);
  const accountKey = accountKeyOf(source);
  const accountId = ensureSourceAccount(db, source, accountKey).id;
  if (source === 'apple-notes') {
    db.prepare(
      `INSERT OR IGNORE INTO apple_notes_stores(epoch,path,device,inode,active)
       VALUES('fixture-store','/fixture/NoteStore.sqlite','1','2',1)`,
    ).run();
    bindAppleNotesAccount(db, accountId, 'fixture-store', accountKey);
  }
  // As activation does, a chat account gets its unread start (chatUnreadStarts.ts): connected at 0, before every message.
  if (source === 'imessage' || source === 'whatsapp') recordChatUnreadStart(db, accountId, 0);
  setSourceEnabled(db, accountId, true);
  beginSourceOperation(db, accountId, 'main');
  const ingestionOptions = {
    limits: { records: 1000, bytes: 10_000_000 },
    now,
    ...(options.normalization
      ? { normalizationVersion: options.normalization.version, normalize: options.normalization.normalize }
      : {}),
  };
  let ingest = new SourceIngestion(db, { [source]: repo }, ingestionOptions);
  let sequence = 0;
  const delivered = new Map<string, SourcePayload>();

  const identity = (): Omit<SourceEnvelope & { type: 'batch' }, 'type' | 'mutations' | 'terminal'> => {
    const c = getSourceConnection(db, accountId);
    const n = sequence++;
    return {
      contractVersion: 1,
      source,
      accountId,
      streamId: 'main',
      ingestionOperationId: c.ingestion_operation_id!,
      generation: c.generation,
      batchId: `b-${n}`,
      sequence: n,
      checkpoint: { cursor: n },
    };
  };
  const send = (mutations: SourceMutation[]): void => {
    ingest.accept({ ...identity(), type: 'batch', terminal: false, mutations }, 'available');
  };
  const nativeKeyOf = (key: string): string => (delivered.get(key) ?? fixturePayload(key, source)).nativeKey;
  const recordId = (key: string): string => {
    const record = readSourceRecords(db, accountId, [nativeKeyOf(key)]).get(nativeKeyOf(key));
    if (!record) throw new Error(`no record for ${key}`);
    return record.id;
  };
  const payload = (key: string): SourcePayload => {
    const p = delivered.get(key);
    if (!p) throw new Error(`nothing delivered for ${key}`);
    return p;
  };

  /** Apple Contacts proves deletion only by an authoritative complete snapshot that omits the card. */
  const completeSnapshotWithout = (key: string): void => {
    beginSourceOperation(db, accountId, 'main');
    sequence = 0;
    const base = identity();
    const snapshotId = `snap-${base.batchId}`;
    const scope = { kind: 'account' as const };
    ingest.accept({ ...base, type: 'snapshot-begin', snapshotId, scope, policy: repo.publicationPolicy }, 'available');
    const kept = [...delivered].filter(([k]) => k !== key).map(([, p]) => ({ type: 'upsert' as const, payload: p }));
    const pages: SourceEnvelope[] = [];
    if (kept.length) pages.push({ ...identity(), type: 'snapshot-page', snapshotId, mutations: kept });
    for (const page of pages) ingest.accept(page, 'available');
    ingest.accept(
      {
        ...identity(),
        type: 'snapshot-complete',
        snapshotId,
        scope,
        pageDigests: pages.map((p) => fingerprint(p)),
        authoritative: true,
      },
      'available',
    );
    beginSourceOperation(db, accountId, 'main');
    sequence = 0;
  };

  const drainProjection = async (): Promise<void> => {
    for (let pass = 0; pass < 20; pass++) {
      await stepRagIndex(db);
      await stepContactProjection(db, REGION);
      if (!ragIndexing(db) && contactProjectionStatus(db).pending === 0) return;
    }
    const stuck = db
      .prepare("SELECT target_id,state,error_code FROM source_projection_work WHERE state<>'pending' OR attempts>0")
      .all();
    throw new Error(`projection did not drain: ${JSON.stringify(stuck)}`);
  };

  return {
    get db() {
      return db;
    },
    source,
    accountId,
    deliver(key, text) {
      const next = withText(fixturePayload(key, source), text);
      delivered.set(key, next);
      send([{ type: 'upsert', payload: next }]);
      const ref = getCurrentSourceVersion(db, recordId(key));
      if (!ref) throw new Error(`no retained version for ${key}`);
      return ref;
    },
    proveDeletion(key, reason) {
      const last = payload(key);
      if (last.source === 'whatsapp')
        send([
          {
            type: 'upsert',
            payload: deletedWhatsappPayload(last, {
              at: now(),
              reason: (reason ?? 'sender-deleted') as WhatsappDeletionReason,
            }),
          },
        ]);
      else if (last.source === 'obsidian')
        send([{ type: 'upsert', payload: { ...last, removedAt: now(), removedReason: 'missing' } }]);
      else if (last.source === 'apple-contacts') completeSnapshotWithout(key);
      else send([{ type: 'delete', nativeKey: last.nativeKey }]);
    },
    send,
    payload,
    recordId,
    status: (id) => getSourceLifecycle(db, id),
    versionText(ref) {
      const value = readSourceVersion(db, ref)?.value;
      if (!value) return null;
      return value.payload.source === 'google-drive' ? value.payload.description : value.normalized.body;
    },
    versionCount: (id) =>
      (db.prepare('SELECT count(*) n FROM source_record_versions WHERE record_id=?').get(id) as { n: number }).n,
    drainProjection,
    async purge(ref) {
      const preview = previewRecordDeletion(db, ref.recordId);
      if (!preview) throw new Error(`nothing to delete for ${ref.recordId}`);
      const job = acceptRecordDeletion(db, preview, now());
      const status = runRecordPurgePages(db, job.id);
      if (status.status !== 'complete') throw new Error(`purge ${status.status}: ${status.errorCode ?? 'none'}`);
      await drainProjection();
    },
    async search(text) {
      const results = await searchCurrentSources(
        db,
        text,
        {
          query: async (request) =>
            runRagSearch(
              db,
              request.query,
              request.k ?? 8,
              request.mode ?? 'hybrid',
              null,
              'model-unavailable',
              ragIndexing(db),
              request.scope,
            ),
        },
        undefined,
        { region: REGION, now },
      );
      return (results.sourceHits ?? []).map((hit) => ({
        id: hit.recordId,
        version: hit.version,
        sourceStatus: hit.sourceStatus,
      }));
    },
    activeIds() {
      // The real active views, never the eligibility predicate restated: what each would show of this account.
      const ids = new Set<string>();
      // Inbox and Unread: the Inbox list reader (Standard), for an Inbox source.
      if (isInboxSource(source))
        for (const unread of [false, true])
          for (const row of listInboxSource(db, { source, accountId, limit: 50, unread }, now()).rows) ids.add(row.id);
      // Conversation recency and Contact history: every Contact's interactions on this account.
      for (const { id } of db.prepare('SELECT id FROM contacts').all() as Array<{ id: string }>)
        for (const item of listContactInteractions(db, id, { limit: 50 }).items)
          if (item.accountId === accountId) ids.add(item.recordId);
      // Current card recognition: a card that anchors its Contact.
      for (const { record_id } of db
        .prepare('SELECT record_id FROM contact_source_cards WHERE account_id=?')
        .all(accountId) as Array<{ record_id: string }>)
        if (getContactForSourceCard(db, record_id) !== null) ids.add(record_id);
      return [...ids].sort();
    },
    reopen() {
      db.close();
      db = open(path);
      ingest = new SourceIngestion(db, { [source]: repo }, ingestionOptions);
    },
    close() {
      if (db.open) db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
