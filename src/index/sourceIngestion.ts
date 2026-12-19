/**
 * prepare outside lock -> enabled/generation/slot -> saved receipt? -> replay
 *                      -> active/sequence -> source + version + work + checkpoint -> commit
 * on-complete pages -> bounded buffer -> explicit authority -> one transaction
 * failure -> rollback; unpublished snapshot -> abandon and refetch
 *
 * Delete from Brief wins over every delivery: an upsert of a purged record or of an individually suppressed
 * identity (source, canonical account key, native key) writes nothing, captures no version and queues no work, and
 * its page still commits so progress advances (retain-deleted-source-records, source-sync "Individually purged key
 * is delivered"). The check runs inside the publishing transaction, so a page prepared or buffered before the
 * purge was accepted cannot republish it.
 *
 * A source's own deletion (explicit delete, authoritative snapshot absence, a
 * tombstone or missing-note mark) retains every acquired version and marks the
 * record Deleted at source; it never removes the record's content
 * (retain-deleted-source-records). Only local purge removes it.
 */
import { randomUUID } from 'node:crypto';
import { observeSourceLifecycle } from '../shared/node/sourceLifecycle';
import type { Db } from '../db';
import { getSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import { observeChatRead, expireChatReads } from '../db/inbox/chatReadObservations';
import { readSourceRecords, putSourceRecord, type SourceRecord } from '../db/source/sourceRecords';
import { canonical, fingerprint } from '../source/fingerprint';
import { enqueueProjection } from '../db/source/sourceProjection';
import {
  hasActiveSnapshot,
  insertSnapshot,
  updateSnapshotDigests,
  markSnapshotSeen,
  isSnapshotSeen,
  finishSnapshot,
  abandonSourceOperation,
  checkNext,
  checkOperation,
  checkSnapshot,
  commitReceipt,
  getSnapshot,
  markSourceCommitted,
  replayReceipt,
  sourceCheckpoint,
} from '../db/source/sourceSync';
import { recordSetAside, restoreSetAside } from '../db/source/sourceSetAside';
import { normalizeContent, NORMALIZATION_VERSION, type NormalizedContent } from '../shared/node/contentNormalization';
import {
  requireSource,
  SourceContractError,
  validateEnvelope,
  type SourceEnvelope,
  type SourceMutation,
  type SourcePayload,
  type CommittedAcknowledgment,
  type ReceivedProgress,
  type SnapshotScope,
  mutationKey,
} from '../source/contract';
import { retainSourceDeletedRecords, type RetainedState } from '../db/source/sourceRepositoryHelpers';
import { restoreSourceDeletedFiles } from '../db/source/sourceRecordFiles';
import { captureSourceVersion, hasRetainedVersionStore } from '../db/source/sourceVersions';
import { observeMessageSighting } from '../db/stars/messageStarLifecycle';
import {
  getSourceLifecycle,
  isRecordPurged,
  isSourceIdentitySuppressed,
  restoreSourceRecord,
  retainSourceDeletion,
} from '../db/source/sourceLifecycle';
import {
  SNAPSHOT_ABSENCE_REASON,
  SOURCE_ACCESS_LOST_REASON,
  SOURCE_DELETION_REASON,
  retainableContent,
  sourceDeletionIsFinal,
  suppressionAliases,
  sourceLifecycleMark,
} from '../source/sourceDeletion';
import type { SourceDeletionEvidence } from '../shared/web/sourceLifecycle';
import {
  sourceRepository,
  type SourceRepositories,
  type SourceRepository,
  type StoredSource,
} from '../db/source/sourceRepository';
interface Prepared {
  mutation: SourceMutation;
  observed: SourceRecord | undefined;
  stored?: StoredSource;
  /** Delete from Brief suppressed this identity when the page was prepared (re-checked in the transaction). */
  suppressed?: boolean;
  inputHash?: string;
  payloadHash?: string;
}
interface BufferState {
  begin: Extract<
    SourceEnvelope,
    {
      type: 'snapshot-begin';
    }
  >;
  beginDigest: string;
  pages: Array<{
    envelope: Extract<
      SourceEnvelope,
      {
        type: 'snapshot-page';
      }
    >;
    digest: string;
  }>;
  bytes: number;
  records: number;
}
export interface IngestionOptions {
  limits: {
    records: number;
    bytes: number;
  };
  normalizationVersion?: number;
  normalize?: (payload: SourcePayload) => NormalizedContent;
  /** Deterministic failure/interleaving seam; production supplies none. */
  beforeCommit?: () => void;
  /** The clock for capture and deletion observation times; tests inject one. */
  now?: () => number;
  /**
   * When the provider check delivering these envelopes started (D6), handed to every repository write so a provider
   * star observation can be fenced against a confirmed star write. None for writes no check is behind.
   */
  checkStartedAt?: number;
}
export type SourceAvailability = 'available' | 'permission-denied' | 'unavailable';
export class SourceIngestion {
  private buffers = new Map<string, BufferState>();
  private version: number;
  private now: () => number;
  constructor(
    private db: Db,
    private repositories: SourceRepositories,
    private options: IngestionOptions,
  ) {
    requireSource(
      Number.isSafeInteger(options.limits.records) &&
        options.limits.records > 0 &&
        Number.isSafeInteger(options.limits.bytes) &&
        options.limits.bytes > 0,
      'invalid-snapshot-limits',
    );
    this.version = options.normalizationVersion ?? NORMALIZATION_VERSION;
    this.now = options.now ?? Date.now;
    observeSourceLifecycle(db, this);
  }
  /** Called synchronously by account lifecycle changes, without requiring another delivery. */
  discardSourceBuffers(accountId: string): void {
    for (const [id, buffer] of this.buffers) if (buffer.begin.accountId === accountId) this.buffers.delete(id);
  }
  cancel(accountId: string, operationId: string): void {
    for (const [id, b] of this.buffers)
      if (b.begin.accountId === accountId && b.begin.ingestionOperationId === operationId) this.buffers.delete(id);
    abandonSourceOperation(this.db, accountId, operationId);
  }
  /** Call once when opening an owner after restart. Buffered pages cannot survive it. */
  recover(accountId: string): void {
    const c = getSourceConnection(this.db, accountId);
    if (c.ingestion_status === 'active' && hasActiveSnapshot(this.db, accountId, c.ingestion_operation_id))
      this.cancel(accountId, c.ingestion_operation_id!);
  }
  accept(
    input: SourceEnvelope,
    availability: SourceAvailability,
    expectedRevisions?: ReadonlyMap<string, number | null>,
  ): CommittedAcknowledgment | ReceivedProgress {
    const account = getSourceAccount(this.db, input.accountId);
    validateEnvelope(input, account);
    // Detach mutable connector-owned objects before retaining any buffered pages.
    const e = structuredClone(input);
    const repo = sourceRepository(this.repositories, e.source);
    const digest = fingerprint(e);
    if (availability !== 'available') {
      this.cancel(e.accountId, e.ingestionOperationId);
      throw new SourceContractError(availability);
    }
    try {
      checkOperation(this.db, e);
      const replay = replayReceipt(this.db, e, digest);
      if (replay) return replay;
      if (e.type === 'snapshot-begin') return this.begin(e, repo, digest);
      if (e.type === 'batch') {
        requireSource(!hasActiveSnapshot(this.db, e.accountId, e.ingestionOperationId), 'snapshot-active');
        return this.publish(e, repo, e.mutations, digest, () => {
          checkNext(this.db, e);
          if (expectedRevisions) {
            const current = readSourceRecords(this.db, e.accountId, [...expectedRevisions.keys()]);
            for (const [key, revision] of expectedRevisions)
              requireSource(
                revision === null
                  ? !current.has(key)
                  : current.get(key)?.state === 'live' && current.get(key)?.revision === revision,
                'stale-record-revision',
              );
          }
        });
      }
      const run = checkSnapshot(this.db, e, e.type === 'snapshot-complete' ? e.scope : undefined);
      if (run.policy === 'on-complete') return this.buffered(e, repo, digest);
      if (e.type === 'snapshot-page')
        return this.publish(
          e,
          repo,
          e.mutations,
          digest,
          () => checkNext(this.db, e),
          () => {
            checkSnapshot(this.db, e);
            this.markSeen(e.snapshotId, e.mutations);
            const digests = JSON.parse(checkSnapshot(this.db, e).page_digests_json) as string[];
            digests.push(digest);
            updateSnapshotDigests(this.db, e.snapshotId, digests);
          },
        );
      return this.publish(
        e,
        repo,
        [],
        digest,
        () => {
          checkNext(this.db, e);
          const current = checkSnapshot(this.db, e, e.scope);
          requireSource(current.page_digests_json === canonical(e.pageDigests), 'missing-pages');
        },
        () => {
          this.reconcile(e, repo);
          this.completeSnapshot(e.snapshotId);
        },
      );
    } catch (error) {
      // Any invalid buffered sequence/authority discards undurable pages, never partial publication.
      if ('snapshotId' in e && this.buffers.has(e.snapshotId)) this.cancel(e.accountId, e.ingestionOperationId);
      throw error;
    }
  }
  private begin(
    e: Extract<
      SourceEnvelope,
      {
        type: 'snapshot-begin';
      }
    >,
    repo: SourceRepository,
    digest: string,
  ): CommittedAcknowledgment | ReceivedProgress {
    repo.validateScope(e.scope);
    requireSource(e.policy === repo.publicationPolicy, 'publication-policy-mismatch');
    const old = this.buffers.get(e.snapshotId);
    if (old) {
      requireSource(old.beginDigest === digest, 'conflicting-replay');
      return { state: 'received', batchId: e.batchId, sequence: e.sequence };
    }
    const bytes = Buffer.byteLength(canonical(e));
    requireSource(bytes <= this.options.limits.bytes, 'snapshot-limit');
    const result = this.db
      .transaction(() => {
        checkNext(this.db, e);
        requireSource(!getSnapshot(this.db, e.snapshotId), 'snapshot-id-reused');
        requireSource(!hasActiveSnapshot(this.db, e.accountId, e.ingestionOperationId), 'snapshot-active');
        insertSnapshot(this.db, e);
        return e.policy === 'per-page' ? commitReceipt(this.db, e, digest, false) : undefined;
      })
      .immediate();
    if (result) return result;
    this.buffers.set(e.snapshotId, { begin: e, beginDigest: digest, pages: [], bytes, records: 0 });
    return { state: 'received', batchId: e.batchId, sequence: e.sequence };
  }
  private buffered(
    e: Extract<
      SourceEnvelope,
      {
        type: 'snapshot-page' | 'snapshot-complete';
      }
    >,
    repo: SourceRepository,
    digest: string,
  ): CommittedAcknowledgment | ReceivedProgress {
    const b = this.buffers.get(e.snapshotId);
    requireSource(b, 'snapshot-refetch-required');
    requireSource(e.batchId !== b.begin.batchId, 'conflicting-replay');
    if (e.type === 'snapshot-page') {
      const duplicate = b.pages.find((p) => p.envelope.batchId === e.batchId || p.envelope.sequence === e.sequence);
      if (duplicate) {
        requireSource(duplicate.digest === digest, 'conflicting-replay');
        return { state: 'received', batchId: e.batchId, sequence: e.sequence };
      }
      requireSource(e.sequence === b.begin.sequence + b.pages.length + 1, 'out-of-order');
      const bytes = Buffer.byteLength(canonical(e)) + Buffer.byteLength(digest);
      requireSource(
        b.bytes + bytes <= this.options.limits.bytes && b.records + e.mutations.length <= this.options.limits.records,
        'snapshot-limit',
      );
      b.pages.push({ envelope: e, digest });
      b.bytes += bytes;
      b.records += e.mutations.length;
      return { state: 'received', batchId: e.batchId, sequence: e.sequence };
    }
    requireSource(!b.pages.some((p) => p.envelope.batchId === e.batchId), 'conflicting-replay');
    requireSource(e.sequence === b.begin.sequence + b.pages.length + 1, 'out-of-order');
    requireSource(canonical(e.pageDigests) === canonical(b.pages.map((p) => p.digest)), 'missing-pages');
    const mutations = b.pages.flatMap((p) => p.envelope.mutations);
    const result = this.publish(
      e,
      repo,
      mutations,
      digest,
      () => {
        checkNext(this.db, e, b.begin.sequence);
        checkSnapshot(this.db, e, e.scope);
      },
      (values, prepared) => {
        repo.publishSnapshot?.(this.db, e.accountId, values, prepared);
        this.markSeen(e.snapshotId, mutations);
        this.reconcile(e, repo);
        this.completeSnapshot(e.snapshotId);
      },
      true,
      b.bytes,
    );
    this.buffers.delete(e.snapshotId);
    return result;
  }
  private prepare(e: SourceEnvelope, repo: SourceRepository, mutations: SourceMutation[]): Prepared[] {
    const keys = mutations.map(mutationKey);
    requireSource(new Set(keys).size === keys.length, 'duplicate-native-key');
    const records = readSourceRecords(this.db, e.accountId, keys);
    const accountKey = getSourceAccount(this.db, e.accountId).account_key;
    return mutations.map((m) => {
      const observed = records.get(mutationKey(m));
      if (m.type !== 'upsert') return { mutation: m, observed };
      // A source may carry forward state its acquisition does not re-deliver (Drive's read text for an unchanged file
      // version, complete-uat-ws05-search-drive D6), before the delivery is fingerprinted.
      const carried =
        observed?.state === 'live' && repo.carryForward ? repo.carryForward(this.db, observed, m.payload) : m.payload;
      if (carried !== m.payload) m = { ...m, payload: carried };
      const inputHash = fingerprint(m.payload);
      const previous =
        observed?.state === 'live' &&
        observed.input_hash === inputHash &&
        observed.normalization_version === this.version
          ? repo.readStored(this.db, observed)
          : undefined;
      const stored = {
        payload: m.payload,
        normalized: previous?.normalized ?? (this.options.normalize ?? normalizeContent)(m.payload),
      };
      const suppressed = this.purged(e.source, accountKey, m.payload, observed);
      return { mutation: m, observed, stored, suppressed, inputHash, payloadHash: fingerprint(stored) };
    });
  }
  private publish(
    e: SourceEnvelope,
    repo: SourceRepository,
    mutations: SourceMutation[],
    digest: string,
    validate: () => void,
    finish?: (values: StoredSource[], prepared: unknown) => void,
    whole = false,
    bufferBytes = 0,
  ): CommittedAcknowledgment {
    for (let attempt = 0; attempt < 3; attempt++) {
      const prepared = this.prepare(e, repo, mutations);
      const values = prepared.flatMap((p) => (p.stored && !p.suppressed ? [p.stored] : []));
      if (whole)
        requireSource(
          bufferBytes + Buffer.byteLength(canonical(values)) <= this.options.limits.bytes,
          'snapshot-limit',
        );
      const identity = whole ? repo.prepareSnapshot?.(values) : undefined;
      this.options.beforeCommit?.();
      try {
        return this.db
          .transaction(() => {
            const replay = replayReceipt(this.db, e, digest);
            if (replay) return replay;
            validate();
            const current = readSourceRecords(
              this.db,
              e.accountId,
              prepared.map((p) => mutationKey(p.mutation)),
            );
            for (const p of prepared) {
              const key = mutationKey(p.mutation);
              requireSource(canonical(current.get(key) ?? null) === canonical(p.observed ?? null), 'stale-preparation');
            }
            for (const p of prepared) this.write(e, repo, p);
            finish?.(values, identity);
            // The set-aside items and the commit time go with the page and its checkpoint, or not at all
            // (make-source-imports-resilient D4, D10). A replay returned above, so it writes neither again. The commit
            // time moves only for an envelope that changes something (review S11): mutations, set-aside or restored
            // entries, or a new checkpoint. An empty envelope (Gmail's anchor at each run start) is no progress, so it
            // does not clear a recorded failure.
            const committedAt = this.now();
            const items = e.type === 'batch' ? (e.setAside?.length ?? 0) + (e.restored?.length ?? 0) : 0;
            let observed = false;
            if (e.type === 'batch' && e.chatReads?.length) {
              expireChatReads(this.db, e.accountId, committedAt);
              const held = readSourceRecords(
                this.db,
                e.accountId,
                e.chatReads.map((o) => o.nativeKey),
              );
              for (const o of e.chatReads) {
                const record = held.get(o.nativeKey);
                if (record && observeChatRead(this.db, e.accountId, record.id, o.read, o.observedAt, committedAt))
                  observed = true;
              }
            }
            const progressed =
              observed ||
              mutations.length > 0 ||
              items > 0 ||
              canonical(sourceCheckpoint(this.db, e.accountId, e.streamId)) !== canonical(e.checkpoint);
            if (e.type === 'batch') {
              restoreSetAside(this.db, e.accountId, e.restored ?? []);
              recordSetAside(this.db, e.accountId, e.setAside ?? [], committedAt);
            }
            if (progressed) markSourceCommitted(this.db, e.accountId, committedAt);
            return commitReceipt(
              this.db,
              e,
              digest,
              e.type === 'snapshot-complete' || (e.type === 'batch' && e.terminal),
            );
          })
          .immediate();
      } catch (error) {
        if (!(error instanceof SourceContractError) || error.code !== 'stale-preparation') throw error;
      }
    }
    throw new SourceContractError('preparation-contention');
  }
  private write(e: SourceEnvelope, repo: SourceRepository, p: Prepared): void {
    const now = this.now();
    if (p.mutation.type === 'delete') {
      if (p.observed)
        this.retainDeletion(repo, p.observed, e.generation, {
          reason: SOURCE_DELETION_REASON,
          sourceDeletedAt: null,
          observedAt: now,
        });
      return;
    }
    // Access lost (complete-uat-ws05-search-drive D4): kept like a deletion, but out of new Search and Ask.
    if (p.mutation.type === 'access-lost') {
      if (!p.observed) return;
      // The source's owner may say the account's own record cannot lose access: then it was deleted.
      const state = repo.unreachableState?.(this.db, p.observed) ?? 'access-lost';
      this.retainDeletion(
        repo,
        p.observed,
        e.generation,
        {
          reason: state === 'access-lost' ? SOURCE_ACCESS_LOST_REASON : SOURCE_DELETION_REASON,
          sourceDeletedAt: null,
          observedAt: now,
        },
        state,
      );
      return;
    }
    const old = p.observed;
    // Delete from Brief wins: nothing is recreated, versioned or queued, and the page still commits (progress).
    if (this.purged(e.source, getSourceAccount(this.db, e.accountId).account_key, p.mutation.payload, old)) return;
    const mark = sourceLifecycleMark(p.mutation.payload);
    // A tombstone or missing-note mark is evidence about a record Brief holds; it never creates (or revives) one.
    if (mark?.kind === 'deleted' && old?.state !== 'live') return;
    const retains = hasRetainedVersionStore(this.db);
    const lifecycle = old && retains ? getSourceLifecycle(this.db, old.id) : null;
    // A source whose own deletion mark is final (WhatsApp's tombstone) treats a later copy as stale history, never
    // restoration: the delivery is ignored and progress still advances.
    if (!mark && old?.state === 'live' && lifecycle?.state === 'deleted-at-source' && sourceDeletionIsFinal(e.source))
      return;
    const changed = !old || old.state === 'deleted' || old.payload_hash !== p.payloadHash;
    const record: SourceRecord = {
      id: old?.id ?? randomUUID(),
      account_id: e.accountId,
      native_key: p.mutation.payload.nativeKey,
      kind: e.source,
      revision: (old?.revision ?? 0) + (changed ? 1 : 0),
      input_hash: p.inputHash!,
      normalization_version: this.version,
      payload_hash: p.payloadHash!,
      state: 'live',
    };
    // An identical re-delivery writes no row (stop-unchanged-source-rewrites D1): the upsert would fire the attention
    // triggers and grow the WAL for nothing. Sightings below still record in this transaction.
    const unchanged =
      old !== undefined &&
      old.state === 'live' &&
      old.payload_hash === p.payloadHash &&
      old.input_hash === p.inputHash &&
      old.normalization_version === this.version;
    // A deletion mark replaces content in place (WhatsApp blanks it): retain what was acquired first. A record
    // acquired before retained versions existed has no version yet.
    if (retains && mark?.kind === 'deleted' && old && lifecycle?.state !== 'deleted-at-source') {
      const held = repo.readStored(this.db, old);
      const content = held && retainableContent(held.payload);
      if (held && content) captureSourceVersion(this.db, old, { ...held, payload: content }, now);
    }
    if (!unchanged) putSourceRecord(this.db, record);
    if (changed)
      repo.write(
        this.db,
        record,
        p.stored!,
        this.options.checkStartedAt === undefined ? undefined : { startedAt: this.options.checkStartedAt },
      );
    // A sighting, changed or not: a source that reconciles by absence needs
    // to know this delivery saw the record, and it must commit with it.
    repo.sighted?.(this.db, record, p.stored!);
    // A check's unchanged sighting still observes the message's star (a changed one does in repo.write): a stale
    // `synced` star whose provider state came back identical is the provider's again (message-stars D6).
    if (!changed && this.options.checkStartedAt !== undefined)
      observeMessageSighting(this.db, record.id, this.options.checkStartedAt);
    if (changed) {
      // A marked payload is a lifecycle transition, never content. The same payload under a new normalization is a
      // new representation, not a provider edit.
      if (retains && !mark)
        captureSourceVersion(
          this.db,
          record,
          p.stored!,
          now,
          old?.state === 'live' && old.input_hash === p.inputHash ? 'normalized' : 'acquired',
        );
      enqueueProjection(this.db, record, e.generation);
    }
    if (!retains) return;
    if (mark?.kind === 'deleted')
      retainSourceDeletion(this.db, record, {
        reason: mark.reason,
        sourceDeletedAt: mark.sourceDeletedAt,
        observedAt: mark.observedAt ?? now,
      });
    else if (lifecycle?.state === 'deleted-at-source' || lifecycle?.state === 'access-lost') {
      restoreSourceRecord(this.db, record.id, now);
      // What the deletion cancelled is acquired again, like any current record's files.
      restoreSourceDeletedFiles(this.db, e.source, record.id, now);
    }
  }
  /** The record was deleted from Brief, or its verified identity is individually suppressed. */
  private purged(
    source: SourceRecord['kind'],
    accountKey: string,
    payload: SourcePayload,
    old: SourceRecord | undefined,
  ): boolean {
    if (!hasRetainedVersionStore(this.db)) return false;
    return (
      (old !== undefined && isRecordPurged(this.db, old.id)) ||
      [payload.nativeKey, ...suppressionAliases(payload)].some((key) =>
        isSourceIdentitySuppressed(this.db, source, accountKey, key),
      )
    );
  }
  /** A source's own authoritative deletion: retained and marked, never removed (only local purge removes). */
  private retainDeletion(
    repo: SourceRepository,
    record: SourceRecord,
    generation: number,
    evidence: SourceDeletionEvidence,
    state: RetainedState = 'deleted-at-source',
  ): void {
    retainSourceDeletedRecords(this.db, repo, [record], generation, evidence, state);
  }
  private markSeen(snapshotId: string, mutations: SourceMutation[]): void {
    for (const m of mutations) if (m.type === 'upsert') markSnapshotSeen(this.db, snapshotId, m.payload.nativeKey);
  }
  private completeSnapshot(id: string): void {
    finishSnapshot(this.db, id);
  }
  private reconcile(
    e: SourceEnvelope & {
      snapshotId: string;
      scope: SnapshotScope;
    },
    repo: SourceRepository,
  ): void {
    let after = '';
    for (;;) {
      const rows = repo.enumerateScope(this.db, e.accountId, e.scope, after, 100);
      if (!rows.length) break;
      for (const row of rows) {
        requireSource(row.account_id === e.accountId && row.id > after, 'invalid-scope-enumeration');
        if (!isSnapshotSeen(this.db, e.snapshotId, row.native_key))
          this.retainDeletion(repo, row, e.generation, {
            reason: SNAPSHOT_ABSENCE_REASON,
            sourceDeletedAt: null,
            observedAt: this.now(),
          });
        after = row.id;
      }
    }
  }
}
