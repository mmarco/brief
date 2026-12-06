/** Fetch and commit an online-only hit before opening its Content detail. */
import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index';
import { getSourceAccount, getSourceConnection, beginSourceOperation } from '../../db/source/sourceAccounts';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { liveGoogleDriveRecordId } from '../../db/source/sourceRecords';
import { googleDriveRepository } from '../../db/google/googleDriveRepository';
import { SourceIngestion } from '../../index/sourceIngestion';
import { mapDriveFile } from '../../connectors/google-drive/source-mapper';
import type { GoogleDriveClient } from '../../connectors/google-drive/api-client';
import type { SourceEnvelope } from '../../source/contract';

export async function resolveDriveHit(
  db: Db,
  accountId: string,
  fileId: string,
  makeClient: (key: string, signal: AbortSignal) => GoogleDriveClient,
  signal: AbortSignal,
): Promise<string | null> {
  const account = getSourceAccount(db, accountId);
  if (account.source !== 'google-drive') return null;
  const initial = getSourceConnection(db, accountId);
  if (!initial.enabled || initial.phase !== 'idle') return null;
  const file = await makeClient(account.account_key, signal).getFile(fileId);
  signal.throwIfAborted();
  if (file.id !== fileId || file.trashed) return null;
  const payload = mapDriveFile(file);
  const ingest = new SourceIngestion(
    db,
    { 'google-drive': googleDriveRepository },
    { limits: { records: 1, bytes: 64 * 1024 } },
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    let connection = getSourceConnection(db, accountId);
    if (!connection.enabled || connection.phase !== 'idle' || connection.generation !== initial.generation) return null;
    if (connection.ingestion_status !== 'active' || !connection.ingestion_operation_id || !connection.stream_id)
      connection = beginSourceOperation(db, accountId, 'google-drive-v1:online-hit');
    const streamId = connection.stream_id!,
      operationId = connection.ingestion_operation_id!;
    const envelope: SourceEnvelope = {
      contractVersion: 1,
      source: 'google-drive',
      accountId,
      streamId,
      ingestionOperationId: operationId,
      generation: initial.generation,
      batchId: randomUUID(),
      sequence: connection.last_sequence + 1,
      checkpoint: sourceCheckpoint(db, accountId, streamId),
      type: 'batch',
      terminal: false,
      mutations: [{ type: 'upsert', payload }],
    };
    try {
      ingest.accept(envelope, 'available');
      return liveGoogleDriveRecordId(db, accountId, fileId) ?? null;
    } catch (error) {
      if (signal.aborted) throw error;
      const latest = getSourceConnection(db, accountId);
      if (!latest.enabled || latest.generation !== initial.generation) return null;
      if (attempt === 2) throw error;
    }
  }
  return null;
}
