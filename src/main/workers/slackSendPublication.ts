import { randomUUID } from 'node:crypto';
import type { Db } from '../../db';
import type { SlackMessageRow } from '../../connectors/slack/rows';
import { mapSlackMessage, slackConversationContext } from '../../connectors/slack/source-mapper';
import { slackAccount } from '../../db/slack/slackAccounts';
import { slackConversation } from '../../db/slack/slackConversations';
import { slackRepository } from '../../db/slack/slack';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { beginSourceOperation, getSourceConnection } from '../../db/source/sourceAccounts';
import {
  markSlackSendPublished,
  retainSlackSendProviderMessage,
  slackSendProviderMessage,
} from '../../db/slack/slackSendAttempts';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { SlackSendAttempt, SlackSendReceipt } from '../../shared/web/slackSend';
import type { SlackSourceSpec } from './backfill-protocol';

/** Submitted composition is deliberately not a fallback for missing provider fields. */
export function verifiedSlackSendMessage(raw: unknown, receipt: SlackSendReceipt): SlackMessageRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    r.ts !== receipt.ts ||
    r.user !== receipt.selfId ||
    typeof r.text !== 'string' ||
    (r.thread_ts === receipt.ts ? null : (r.thread_ts ?? null)) !== receipt.threadTs ||
    (r.client_msg_id !== undefined && r.client_msg_id !== receipt.clientMessageId)
  )
    return null;
  if (r.type !== undefined && r.type !== 'message') return null;
  if (r.subtype !== undefined && r.subtype !== null) return null;
  return {
    channel_id: receipt.conversationId,
    workspace_id: receipt.teamId,
    ts: receipt.ts,
    user_id: receipt.selfId,
    bot_id: null,
    subtype: null,
    thread_ts: receipt.threadTs,
    text: r.text,
    reply_count: 0,
    latest_reply: null,
    edited_ts: null,
    reactions: null,
    thread_last_read: null,
    thread_subscribed: null,
    mentions_self: r.text.includes(`<@${receipt.selfId}>`) ? 1 : 0,
  };
}
export async function publishSlackSend(
  db: Db,
  attempt: SlackSendAttempt,
  spec: SlackSourceSpec,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const receipt = attempt.receipt,
    account = slackAccount(db, attempt.accountId),
    connection = getSourceConnection(db, attempt.accountId);
  if (
    !receipt ||
    !account ||
    connection.generation !== spec.sourceAccount.generation ||
    !connection.enabled ||
    connection.phase !== 'idle'
  )
    throw new Error('slack-send-disconnected');
  const key = `message:${receipt.conversationId}:${receipt.ts}`;
  if (readSourceRecords(db, attempt.accountId, [key]).has(key)) {
    markSlackSendPublished(db, attempt.id, Date.now());
    return;
  }
  const conversation = slackConversation(db, attempt.accountId, receipt.conversationId);
  if (!conversation) return;
  const raw = slackSendProviderMessage(db, attempt.id);
  const native = verifiedSlackSendMessage(raw, receipt);
  if (!native) return;
  retainSlackSendProviderMessage(db, attempt.id, raw);
  // Names come from the next check's import; the parties an acquired message in this conversation has (its DM's
  // member) come from the catalog Brief holds.
  const userName = (): string | null => null;
  const context = slackConversationContext(
    { kind: conversation.kind, name: conversation.name, conversationId: receipt.conversationId },
    { name: null, dm_user: conversation.dm_user_id, members: conversation.member_ids_json },
    account.user_id,
    userName,
  );
  const payload = mapSlackMessage(native, {
    teamId: account.team_id,
    selfId: account.user_id,
    conversationId: receipt.conversationId,
    conversationKind: conversation.kind,
    conversationName: context.name,
    members: context.members,
    userName,
    isBot: () => false,
    channelName: () => null,
    files: [],
  });
  if (!payload) return;
  signal.throwIfAborted();
  const stream = `slack-send:${attempt.id}`,
    operation = beginSourceOperation(db, attempt.accountId, stream);
  const ingest = new SourceIngestion(db, { slack: slackRepository }, { limits: { records: 1, bytes: 1 << 20 } });
  ingest.accept(
    {
      contractVersion: 1,
      source: 'slack',
      accountId: attempt.accountId,
      streamId: stream,
      ingestionOperationId: operation.ingestion_operation_id!,
      generation: spec.sourceAccount.generation,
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
  markSlackSendPublished(db, attempt.id, Date.now());
}
