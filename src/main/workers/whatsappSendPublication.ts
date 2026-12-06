import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { whatsappRepository } from '../../db/whatsapp/whatsapp';
import { publishWhatsappCreatedGroup } from '../../db/whatsapp/whatsappChatCatalog';
import { sentWhatsappAttachmentJob } from '../../db/whatsapp/whatsappFiles';
import {
  getWhatsappOperationExecution,
  markWhatsappSendSynchronized,
  whatsappNativeSendEnvelope,
  whatsappSendPublicationChat,
} from '../../db/whatsapp/whatsappSendExecution';
import { mapWhatsappSendEnvelope } from '../../connectors/whatsapp/source-mapper';
import { SourceIngestion } from '../../index/sourceIngestion';
import { whatsappNativeKey } from '../../source/payloads/whatsapp';
import { publishWhatsappSentFile } from '../storage/whatsappFileStore';
import type { WhatsappExecutionContext } from './whatsappSendWorker';
import { whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';

/** A complete publication stays inside the same queued outbound part as its helper turn. */
export async function publishWhatsappSend(
  db: Db,
  operationId: string,
  context: WhatsappExecutionContext,
  sourceFileRoot: string,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<void> {
  signal.throwIfAborted();
  const execution = getWhatsappOperationExecution(db, context.accountId, operationId);
  const connection = getSourceConnection(db, context.accountId);
  if (
    !execution ||
    execution.operation.state !== 'sent' ||
    execution.accountGeneration !== context.accountGeneration ||
    execution.storeBinding !== context.storeBinding ||
    execution.accountJid !== context.accountJid ||
    !connection.enabled ||
    connection.generation !== context.accountGeneration ||
    connection.phase !== 'idle'
  )
    throw new Error('whatsapp-send-publication-fenced');
  const operation = execution.operation;
  if (execution.part.kind === 'create-group') {
    if (!operation.groupResult || operation.groupResult.groupJid !== operation.nativeMessageId)
      throw new Error('whatsapp-send-group-result-missing');
    publishWhatsappCreatedGroup(db, {
      accountId: context.accountId,
      accountGeneration: context.accountGeneration,
      storeBinding: context.storeBinding,
      name: execution.part.name,
      receivedAt: now(),
      ...operation.groupResult,
    });
    markWhatsappSendSynchronized(
      db,
      context.accountId,
      operationId,
      context.accountGeneration,
      context.storeBinding,
      now(),
    );
    return;
  }
  const envelope = whatsappNativeSendEnvelope(db, context.accountId, operationId);
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope))
    throw new Error('whatsapp-send-native-envelope-missing');
  const native = envelope as Record<string, unknown>;
  const ownLid = whatsappStoreFor(db, context.accountId)?.own_lid;
  const selfLid =
    execution.targetJid === context.accountJid &&
    typeof native.chatJid === 'string' &&
    native.chatJid === ownLid &&
    typeof native.senderJid === 'string' &&
    /^([A-Za-z0-9._-]{1,128}):[0-9]+@lid$/.test(native.senderJid) &&
    native.senderJid.replace(/:[0-9]+@lid$/, '@lid') === ownLid;
  if (
    native.nativeId !== operation.nativeMessageId ||
    native.accountJid !== context.accountJid ||
    (native.chatJid !== execution.targetJid && !selfLid) ||
    typeof native.chatJid !== 'string' ||
    typeof native.nativeId !== 'string'
  )
    throw new Error('whatsapp-send-native-envelope-mismatch');
  // The helper's normal acquisition canonicalizes the authenticated own LID to PN before storing chat and sender.
  // Project only source identity; the immutable native envelope and receipt retain the original LID evidence.
  const chatJid = selfLid ? context.accountJid : native.chatJid;
  const sourceEnvelope = selfLid ? { ...native, chatJid, senderJid: context.accountJid } : native;
  const key = whatsappNativeKey(chatJid, native.nativeId);
  const existing = readSourceRecords(db, context.accountId, [key]).get(key);
  if (!existing) {
    const chat = whatsappSendPublicationChat(db, context.accountId, chatJid);
    const payload = mapWhatsappSendEnvelope(sourceEnvelope, {
      region: 'US',
      ownJid: context.accountJid,
      chatName: chat.name,
      members: chat.members,
      name: () => null,
      reactions: [],
    });
    if (
      !payload ||
      payload.nativeKey !== key ||
      payload.messageId !== native.nativeId ||
      payload.direction !== 'outgoing'
    )
      throw new Error('whatsapp-send-native-map-failed');
    signal.throwIfAborted();
    const stream = `whatsapp-send:${operationId}`;
    const sourceOperation = beginSourceOperation(db, context.accountId, stream);
    const ingest = new SourceIngestion(
      db,
      { whatsapp: whatsappRepository },
      { limits: { records: 1, bytes: 1 << 20 } },
    );
    ingest.accept(
      {
        contractVersion: 1,
        source: 'whatsapp',
        accountId: context.accountId,
        streamId: stream,
        ingestionOperationId: sourceOperation.ingestion_operation_id!,
        generation: context.accountGeneration,
        batchId: randomUUID(),
        sequence: 0,
        checkpoint: null,
        type: 'batch',
        terminal: true,
        mutations: [{ type: 'upsert', payload }],
      },
      'available',
      new Map([[key, null]]),
    );
  }
  // An acquired edit/tombstone is authoritative; the original receipt does not replace it.
  if (execution.part.kind === 'file' && (!existing || (existing.state === 'live' && existing.revision === 1))) {
    const job = sentWhatsappAttachmentJob(db, context.accountId, chatJid, native.nativeId);
    if (!job) throw new Error('whatsapp-send-source-file-missing');
    await publishWhatsappSentFile(
      db,
      sourceFileRoot,
      context.draftFileRoot,
      context.accountId,
      context.accountGeneration,
      operationId,
      execution.part.file.id,
      chatJid,
      native.nativeId,
      signal,
    );
  }
  markWhatsappSendSynchronized(
    db,
    context.accountId,
    operationId,
    context.accountGeneration,
    context.storeBinding,
    now(),
  );
}
