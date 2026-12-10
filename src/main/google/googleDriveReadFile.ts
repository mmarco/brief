/**
 * An explicit read of one Drive file's text for Ask (complete-uat-ws05-search-drive D6, REV-17/18). Main checks the
 * record (current, Drive), its account (enabled, idle, same generation) and the file's version, fetches the current
 * text through the read-only client and commits it as the record's next source version through ordinary single-record
 * ingestion, like an online hit (googleDriveResolveHit.ts). Nothing is stored when the file changed during the read,
 * the account changed, the type is unsupported or any request failed; a failure never changes the record's lifecycle.
 * No original file, export file or preview bytes are kept.
 *
 * `gstack-shortcut(dec-drive-read-main)`: the fetch is async, but the sanitize and commit of up to
 * DRIVE_READ_MAX_BYTES run on main's thread, as an online hit's commit does. Known cost: a few milliseconds per read.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index';
import { getSourceAccount, getSourceConnection, beginSourceOperation } from '../../db/source/sourceAccounts';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { getSourceRecord, liveGoogleDriveRecordId } from '../../db/source/sourceRecords';
import { getSourceLifecycle } from '../../db/source/sourceLifecycle';
import { googleDriveRepository } from '../../db/google/googleDriveRepository';
import { SourceIngestion } from '../../index/sourceIngestion';
import { mapDriveFile } from '../../connectors/google-drive/source-mapper';
import { GoogleDriveError, type DriveFile } from '../../connectors/google-drive/source-client';
import type { GoogleDriveLiveClient } from './googleDriveLiveClient';
import type { SourceEnvelope, SourcePayloads } from '../../source/contract';

/** How much of a file's text a read stores; more is cut and marked partial. */
export const DRIVE_READ_MAX_BYTES = 2 * 1024 * 1024;

import type { DriveReadOutcome } from '../../shared/web/googleDriveRead';
export type { DriveReadOutcome };

export interface DriveReadResult {
  outcome: DriveReadOutcome;
  recordId: string;
}

type Reader = Pick<GoogleDriveLiveClient, 'getFile' | 'exportText' | 'downloadText'>;

/** How a file type is read: Google Workspace types export (Sheets: the first tab), text types download. */
function readPlan(
  mimeType: string,
): { kind: 'export'; as: 'text/plain' | 'text/csv'; partial: boolean } | { kind: 'download' } | null {
  if (mimeType === 'application/vnd.google-apps.document' || mimeType === 'application/vnd.google-apps.presentation')
    return { kind: 'export', as: 'text/plain', partial: false };
  // Google exports a Sheet's first tab only, and whether there are others is not known here.
  if (mimeType === 'application/vnd.google-apps.spreadsheet') return { kind: 'export', as: 'text/csv', partial: true };
  if (
    mimeType.startsWith('text/') ||
    ['application/json', 'application/xml', 'application/x-yaml', 'application/yaml', 'application/csv'].includes(
      mimeType,
    )
  )
    return { kind: 'download' };
  return null;
}

/** Plain text as stored: line endings normalized, control characters other than newline and tab removed. */
function sanitize(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

export async function readDriveFile(
  db: Db,
  recordId: string,
  makeClient: (accountKey: string, signal: AbortSignal) => Reader,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<DriveReadResult> {
  const done = (outcome: DriveReadOutcome): DriveReadResult => ({ outcome, recordId });
  const record = getSourceRecord(db, recordId);
  // Only a current Drive record is read: Deleted at source and Access lost keep what Brief holds (REV-18/28).
  if (!record || record.kind !== 'google-drive' || record.state !== 'live') return done('not-current');
  if ((getSourceLifecycle(db, recordId)?.state ?? 'current') !== 'current') return done('not-current');
  const initial = getSourceConnection(db, record.account_id);
  if (!initial.enabled || initial.phase !== 'idle') return done('account-changed');
  const account = getSourceAccount(db, record.account_id);
  const fileId = record.native_key;
  const stillCurrent = () => {
    const c = getSourceConnection(db, record.account_id);
    return c.enabled === 1 && c.phase === 'idle' && c.generation === initial.generation;
  };
  let file: DriveFile, text: string, partial: boolean;
  try {
    const client = makeClient(account.account_key, signal);
    file = await client.getFile(fileId);
    if (file.id !== fileId || file.trashed || !file.version) return done('failed');
    const plan = readPlan(file.mimeType);
    if (!plan) return done('unsupported');
    const fetched =
      plan.kind === 'export'
        ? await client.exportText(fileId, plan.as, DRIVE_READ_MAX_BYTES)
        : await client.downloadText(fileId, DRIVE_READ_MAX_BYTES);
    signal.throwIfAborted();
    if (!stillCurrent()) return done('account-changed');
    // The text belongs to the version read before it; a newer version since means it may not.
    const after = await client.getFile(fileId);
    if (after.version !== file.version) return done('changed');
    text = sanitize(fetched.text);
    partial = fetched.truncated || (plan.kind === 'export' && plan.partial);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof GoogleDriveError && error.code === 'too-large') return done('too-large');
    return done('failed');
  }
  if (!stillCurrent()) return done('account-changed');
  const payload: SourcePayloads['google-drive'] = {
    ...mapDriveFile(file),
    body: text,
    bodyStatus: text ? (partial ? 'partial' : 'ok') : 'source-empty',
    readProviderRevision: mapDriveFile(file).providerRevision!,
    readAt: now(),
  };
  const ingest = new SourceIngestion(
    db,
    { 'google-drive': googleDriveRepository },
    { limits: { records: 1, bytes: DRIVE_READ_MAX_BYTES * 2 + 64 * 1024 } },
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    let connection = getSourceConnection(db, record.account_id);
    if (!stillCurrent()) return done('account-changed');
    // The record must still be current right before the commit: a check that marked it Access lost or Deleted at
    // source meanwhile wins, and the read never restores it (review finding 7). Nothing awaits between here and the
    // commit's own transaction.
    if (
      getSourceRecord(db, recordId)?.state !== 'live' ||
      (getSourceLifecycle(db, recordId)?.state ?? 'current') !== 'current'
    )
      return done('not-current');
    if (connection.ingestion_status !== 'active' || !connection.ingestion_operation_id || !connection.stream_id)
      connection = beginSourceOperation(db, record.account_id, 'google-drive-v1:explicit-read');
    const streamId = connection.stream_id!;
    const envelope: SourceEnvelope = {
      contractVersion: 1,
      source: 'google-drive',
      accountId: record.account_id,
      streamId,
      ingestionOperationId: connection.ingestion_operation_id!,
      generation: initial.generation,
      batchId: randomUUID(),
      sequence: connection.last_sequence + 1,
      checkpoint: sourceCheckpoint(db, record.account_id, streamId),
      type: 'batch',
      terminal: false,
      mutations: [{ type: 'upsert', payload }],
    };
    try {
      ingest.accept(envelope, 'available');
      if (liveGoogleDriveRecordId(db, record.account_id, fileId) !== recordId) return done('changed');
      // Delete from Brief accepted meanwhile: ingestion stored nothing (local purge wins).
      if ((getSourceLifecycle(db, recordId)?.state ?? 'current') !== 'current') return done('not-current');
      return done(payload.bodyStatus === 'partial' ? 'partial' : 'complete');
    } catch (error) {
      signal.throwIfAborted();
      if (!stillCurrent()) return done('account-changed');
      if (attempt === 2) throw error;
    }
  }
  return done('failed');
}
