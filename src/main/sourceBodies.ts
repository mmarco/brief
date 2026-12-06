/**
 * Body hydration from downloaded MIME parts, shared by Gmail and Apple Mail
 * (design.md Decision 7, task 11.7). A message whose selected body part was
 * stored as a private file gets that body written into its record, one
 * terminal batch per message on the source's body stream, only while the
 * record and the file job are still the ones the copy was made for.
 */
import { readFile } from 'node:fs/promises';
import { decodeCharset } from '../connectors/apple-mail/emlx.js';
import type { Db } from '../db';
import { beginSourceOperation } from '../db/source/sourceAccounts';
import { getSourceRecord, type SourceRecord } from '../db/source/sourceRecords';
import type { SourceRepository } from '../db/source/sourceRepository';
import { SourceIngestion } from '../index/sourceIngestion';
import { SourceContractError, type SourceKind, type SourcePayload } from '../source/contract';

/** The source body envelope budget; the private file copy itself has no size cutoff. */
export const BODY_ENVELOPE_BYTES = 32 * 1024 * 1024;

export interface BodyJob {
  record_id: string;
  byte_count: number | null;
  charset: string | null;
  body_format: string | null;
}

export interface HydrateBodiesOptions<J extends BodyJob> {
  db: Db;
  source: Extract<SourceKind, 'gmail' | 'apple-mail'>;
  account: { id: string; generation: number };
  stream: string;
  repository: SourceRepository;
  signal: AbortSignal;
  /** Stop after this many hydrated bodies (one per scheduled file batch). */
  maxJobs?: number | undefined;
  /** Attachment ids whose downloaded part is a message body, oldest first. */
  bodies: Iterable<string>;
  job(id: string): J | undefined;
  /** The verified private copy, or null when it is missing or does not match. */
  verifiedPath(id: string): Promise<string | null>;
  /** An oversized body keeps its file, leaves the body queue and never blocks the bodies behind it. */
  markTooLarge(id: string): void;
  /**
   * The record revision the body belongs to, or null to skip it: the record
   * or the job changed since the copy was made.
   */
  expectedRevision(id: string, job: J, record: SourceRecord): number | null;
  /** The generation fence, before the body operation begins (Apple Mail) or on the operation it began (Gmail). */
  fence: { before(): void } | { after(operationGeneration: number): void };
  bodyStatus(prior: SourcePayload, body: string): SourcePayload['bodyStatus'];
  /** Whether a body lost to a concurrent revision still counts toward maxJobs. */
  countStale: boolean;
  beforeAccept?: ((id: string) => Promise<void>) | undefined;
  beforeCommit?: (() => void) | undefined;
}

export async function hydrateDownloadedBodies<J extends BodyJob>(o: HydrateBodiesOptions<J>): Promise<number> {
  const ingest = new SourceIngestion(
    o.db,
    { [o.source]: o.repository },
    {
      limits: { records: o.source === 'gmail' ? 2000 : 200, bytes: BODY_ENVELOPE_BYTES },
      ...(o.beforeCommit ? { beforeCommit: o.beforeCommit } : {}),
    },
  );
  let hydrated = 0;
  for (const id of o.bodies) {
    if (o.maxJobs !== undefined && hydrated >= o.maxJobs) break;
    o.signal.throwIfAborted();
    const job = o.job(id);
    if (!job) continue;
    const path = await o.verifiedPath(id);
    if (!path) continue;
    if (job.byte_count === null || job.byte_count > BODY_ENVELOPE_BYTES) {
      o.markTooLarge(id);
      continue;
    }
    const raw = await readFile(path);
    await o.beforeAccept?.(id);
    o.signal.throwIfAborted();
    const record = getSourceRecord(o.db, job.record_id);
    if (!record || record.state !== 'live') continue;
    const stored = o.repository.readStored(o.db, record);
    if (stored?.payload.source !== o.source) continue;
    const revision = o.expectedRevision(id, job, record);
    if (revision === null) continue;
    const body = decodeCharset(raw, job.charset ?? undefined);
    if ('before' in o.fence) o.fence.before();
    const operation = beginSourceOperation(o.db, o.account.id, o.stream);
    if ('after' in o.fence) o.fence.after(operation.generation);
    try {
      // The publication precondition rejects a revision an independent writer changed meanwhile.
      ingest.accept(
        {
          contractVersion: 1,
          source: o.source,
          accountId: o.account.id,
          streamId: o.stream,
          ingestionOperationId: operation.ingestion_operation_id!,
          generation: o.account.generation,
          batchId: o.source === 'gmail' ? `body-${id}` : id,
          sequence: 0,
          checkpoint: null,
          type: 'batch',
          terminal: true,
          mutations: [
            {
              type: 'upsert',
              payload: {
                ...stored.payload,
                body,
                bodyFormat: job.body_format as SourcePayload['bodyFormat'],
                bodyStatus: o.bodyStatus(stored.payload, body),
              },
            },
          ],
        },
        'available',
        new Map([[record.native_key, revision]]),
      );
      hydrated++;
    } catch (error) {
      if (!(error instanceof SourceContractError) || error.code !== 'stale-record-revision') throw error;
      if (o.countStale) hydrated++;
    }
  }
  return hydrated;
}
