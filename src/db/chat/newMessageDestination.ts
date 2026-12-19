import type { Db } from '../index';
import type { NewMessageDestination, NewMessageSend } from '../../shared/web/newMessageSend';
import { getSlackSendAttempt } from '../slack/slackSendAttempts';
import { getWhatsappBatch } from '../whatsapp/whatsappSendReads';
import { getImessageBatch } from '../imessage/imessageSendAttempts';
import { getSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { inboxConversationOfRecord } from '../inbox/inboxConversations';
import { chatNativeRecord } from './chatTargets';

const waiting = { state: 'waiting' } as const;
const stopped = { state: 'stopped' } as const;

function ready(db: Db, send: NewMessageSend, recordId: string | null | undefined): NewMessageDestination {
  if (!recordId) return waiting;
  const conversation = inboxConversationOfRecord(db, recordId);
  return conversation?.accountId === send.accountId && conversation.source === send.source
    ? { state: 'ready', recordId, conversation }
    : waiting;
}

function mailRecord(
  db: Db,
  source: 'gmail' | 'outlook-mail' | 'apple-mail',
  accountId: string,
  nativeId: string,
): string | undefined {
  if (source === 'apple-mail') {
    const found = /^Sent Messages\/(\d+)$/.exec(nativeId);
    if (!found) return;
    const mailbox = `imap://${encodeURIComponent(getSourceAccount(db, accountId).account_key)}/Sent%20Messages`;
    const matches = db
      .prepare(
        `SELECT m.record_id
         FROM apple_mail_messages m JOIN source_records r ON r.id=m.record_id
          WHERE m.account_id=? AND m.mailbox_key=? AND m.source_message_id=? AND r.state='live' LIMIT 2`,
      )
      .pluck()
      .all(accountId, mailbox, found[1]) as string[];
    return matches.length === 1 ? matches[0] : undefined;
  }
  const table = source === 'gmail' ? 'gmail_messages' : 'outlook_mail_messages';
  const held = source === 'gmail' ? '' : 'AND m.held=1';
  const matches = db
    .prepare(
      `SELECT m.record_id FROM ${table} m JOIN source_records r ON r.id=m.record_id
      WHERE m.account_id=? AND m.message_id=? AND m.provider_sent=1 AND m.provider_draft=0
        AND r.state='live' ${held} LIMIT 2`,
    )
    .pluck()
    .all(accountId, nativeId) as string[];
  return matches.length === 1 ? matches[0] : undefined;
}

function mailDestination(
  db: Db,
  send: NewMessageSend,
  source: 'gmail' | 'outlook-mail' | 'apple-mail',
  generation: number,
): NewMessageDestination {
  const attempt = db
    .prepare(
      `SELECT a.state, CASE WHEN json_valid(a.outcome_json)
       THEN json_extract(a.outcome_json,'$.evidence.nativeMessageId') END AS nativeId
       FROM email_compose_attempts a JOIN email_compose_drafts d ON d.id=a.draft_id
       WHERE a.id=? AND a.account_id=? AND d.id=? AND d.account_id=a.account_id
         AND d.generation=? AND d.kind='new' AND d.provider=?`,
    )
    .get(send.attemptId, send.accountId, send.draftId, generation, source) as
    { state: string; nativeId: string | null } | undefined;
  if (!attempt || ['cancelled', 'not-sent', 'unknown'].includes(attempt.state)) return stopped;
  if (!attempt.nativeId || !['accepted', 'sent-confirmed'].includes(attempt.state)) return waiting;
  return ready(db, send, mailRecord(db, source, send.accountId, attempt.nativeId));
}

/** A chat conversation is ready by its native identity alone; the record is the imported sent message, when present. */
function chatReady(send: NewMessageSend, nativeConversationId: string, recordId: string | null): NewMessageDestination {
  return {
    state: 'ready',
    conversation: {
      source: send.source,
      accountId: send.accountId,
      identity: { kind: 'native', id: nativeConversationId },
    },
    recordId,
  };
}

/** The imported message of a sent part, or null while the conversation or the message is not in Brief yet. */
function importedRecord(
  db: Db,
  send: NewMessageSend,
  nativeConversationId: string,
  nativeId: string | null,
): string | null {
  if (!nativeId || (send.source !== 'whatsapp' && send.source !== 'slack')) return null;
  try {
    return chatNativeRecord(db, { source: send.source, accountId: send.accountId, nativeConversationId }, nativeId);
  } catch {
    return null;
  }
}

/** Nothing left Brief and nothing still can: every part failed before dispatch or was cancelled. */
const allUnsent = (states: string[]): boolean =>
  states.every((state) => state === 'failed-before-dispatch' || state === 'cancelled');

function slackDestination(db: Db, send: NewMessageSend, generation: number): NewMessageDestination {
  let attempt = getSlackSendAttempt(db, send.attemptId);
  if (
    !attempt ||
    attempt.accountId !== send.accountId ||
    attempt.draftId !== send.draftId ||
    attempt.generation !== generation ||
    attempt.parentId
  )
    return stopped;
  // Retry and Send again are successor attempts of the same draft: the newest one tells the send's state.
  for (let step = 0; step < 20; step += 1) {
    const next = db
      .prepare('SELECT id FROM slack_send_attempts WHERE predecessor_id=? AND account_id=?')
      .pluck()
      .get(attempt.id, send.accountId) as string | undefined;
    const successor = next ? getSlackSendAttempt(db, next) : null;
    if (!successor || successor.draftId !== send.draftId) break;
    attempt = successor;
  }
  if (attempt.receipt && attempt.state === 'acknowledged') {
    const { conversationId, ts } = attempt.receipt;
    return chatReady(send, conversationId, importedRecord(db, send, conversationId, ts));
  }
  // An uncertain post left Brief to the conversation it names (D5).
  if (attempt.state === 'uncertain') return chatReady(send, attempt.nativeConversationId, null);
  return attempt.state === 'rejected' ? stopped : waiting;
}

function whatsappDestination(db: Db, send: NewMessageSend, generation: number): NewMessageDestination {
  const held = db
    .prepare('SELECT 1 FROM whatsapp_send_batches WHERE id=? AND account_id=? AND account_generation=?')
    .get(send.attemptId, send.accountId, generation);
  const batch = held ? getWhatsappBatch(db, send.accountId, send.attemptId) : null;
  if (!batch || batch.draftId !== send.draftId) return stopped;
  // A Retry or Send again of a part is a successor batch of its own, linked to the part's first attempt; its parts
  // belong to this send, also when this batch is itself a successor.
  const roots = batch.operations.map((part) => part.lineage?.rootOperationId ?? part.id);
  const successors = (
    db
      .prepare(
        `SELECT successor_batch_id FROM whatsapp_send_successors
         WHERE account_id=? AND root_operation_id IN (SELECT value FROM json_each(?)) ORDER BY attempt_ordinal`,
      )
      .pluck()
      .all(send.accountId, JSON.stringify(roots)) as string[]
  ).filter((id) => id !== batch.id);
  const parts = [
    ...batch.operations,
    ...successors.flatMap((id) => getWhatsappBatch(db, send.accountId, id)?.operations ?? []),
  ];
  if (allUnsent(parts.map((part) => part.state))) return stopped;
  // A group creation (held from an earlier version) names its conversation only once the group exists. While the
  // creation is unresolved, New message keeps the send and its recovery.
  const creation = parts.find((part) => part.kind === 'create-group' && part.state === 'sent' && part.groupResult);
  const conversation = parts.some((part) => part.kind === 'create-group')
    ? (creation?.groupResult?.groupJid ?? null)
    : batch.targetJid;
  const dispatched = parts.filter((part) => part.state === 'sent' || part.state === 'uncertain');
  if (!conversation || !dispatched.length) return waiting;
  const message = dispatched.find(
    (part) => part.kind !== 'create-group' && part.state === 'sent' && part.nativeMessageId,
  );
  return chatReady(send, conversation, importedRecord(db, send, conversation, message?.nativeMessageId ?? null));
}

function imessageDestination(db: Db, send: NewMessageSend, generation: number): NewMessageDestination {
  const held = db
    .prepare('SELECT 1 FROM imessage_send_batches WHERE id=? AND account_id=? AND draft_id=? AND account_generation=?')
    .get(send.attemptId, send.accountId, send.draftId, generation);
  const batch = held ? getImessageBatch(db, send.accountId, send.attemptId) : null;
  if (!batch || batch.draftId !== send.draftId) return stopped;
  if (allUnsent(batch.parts.map((part) => part.state))) return stopped;
  const dispatched = batch.parts.filter((part) => ['accepted', 'observed', 'uncertain'].includes(part.state));
  if (!dispatched.length) return waiting;
  const record = (guid: string | null): string | undefined => {
    if (!guid) return;
    const ids = db
      .prepare(
        `SELECT m.record_id FROM imessage_messages m JOIN source_records r ON r.id=m.record_id
         WHERE m.account_id=? AND m.guid=? AND m.direction='outgoing' AND r.state='live' LIMIT 2`,
      )
      .pluck()
      .all(send.accountId, guid) as string[];
    return ids.length === 1 ? ids[0] : undefined;
  };
  if (batch.target.kind === 'conversation') {
    const imported = dispatched.map((part) => record(part.nativeGuid)).find((id) => id !== undefined);
    return chatReady(send, batch.target.guid, imported ?? null);
  }
  // A new target: Brief knows the conversation only once Messages shows the chat with the sent message in it.
  for (const part of dispatched) {
    const found = ready(db, send, record(part.nativeGuid));
    if (found.state === 'ready') return found;
  }
  return waiting;
}

export function newMessageDestination(db: Db, send: NewMessageSend): NewMessageDestination {
  const account = getSourceAccount(db, send.accountId);
  const connection = getSourceConnection(db, send.accountId);
  if (account.source !== send.source || connection.phase !== 'idle' || !connection.enabled) return stopped;
  switch (send.source) {
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
      return mailDestination(db, send, send.source, connection.generation);
    case 'slack':
      return slackDestination(db, send, connection.generation);
    case 'whatsapp':
      return whatsappDestination(db, send, connection.generation);
    case 'imessage':
      return imessageDestination(db, send, connection.generation);
  }
}
