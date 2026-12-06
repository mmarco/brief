/** Durable local composition, intentionally outside source records and saved Ask tables. */
import { randomUUID } from 'node:crypto';
import { editSlackComposition, validateSlackComposition, type SlackComposition } from '../../shared/web/slackCompose';
import type { Db } from '../index';
import { requireChatAccount, requireConversation } from './chatLocalState';
import { cleanText } from '../source/inspectionHelpers';
import { validateSlackMentionIdentities } from '../slack/slackMentions';
import {
  getWhatsappPreparation,
  validateWhatsappPreparationTarget,
  writeWhatsappPreparation,
} from '../whatsapp/whatsappSendPreparationStore';
import { validateWhatsappQuote } from '../whatsapp/whatsappReplyTarget';
import { getImessagePreparation, writeImessagePreparation } from '../imessage/imessageSendPreparation';
import { validateImessagePreparation } from '../../shared/web/imessageCompose';
import {
  prepareChatDraftRecipients,
  validateChatDraftRecipientProof,
  requireKnownChatRecipient,
  type ChatRecipientProof,
} from './chatRecipients';
import { CHAT_ADAPTERS } from './adapters/index';
import {
  CHAT_DRAFT_TEXT_BYTES,
  validRecipient,
  type ChatDraft,
  type ChatDraftFile,
  type ChatDraftTarget,
  type ChatRecipient,
  type SaveChatDraft,
} from '../../shared/web/chat';

interface DraftRow {
  id: string;
  source: ChatDraftTarget['source'];
  account_id: string;
  conversation_id: string | null;
  parent_id: string | null;
  body: string;
  revision: number;
  generation: number;
  created_at: number;
  updated_at: number;
}
export function chatDraftRow(db: Db, id: string): DraftRow | null {
  return (db.prepare('SELECT * FROM chat_drafts WHERE id=?').get(id) as DraftRow | undefined) ?? null;
}
export function chatDraftFiles(db: Db, id: string): ChatDraftFile[] {
  return db
    .prepare(
      'SELECT id,draft_id draftId,filename,bytes,state,error_code error FROM chat_draft_files WHERE draft_id=? ORDER BY rowid',
    )
    .all(id) as ChatDraftFile[];
}
export function getChatDraft(db: Db, id: string): ChatDraft | null {
  const row = chatDraftRow(db, id);
  if (!row) return null;
  requireChatAccount(db, row.source, row.account_id);
  const recipients = db
    .prepare(
      'SELECT native_id nativeId,kind,label,contact_id contactId FROM chat_draft_recipients WHERE draft_id=? ORDER BY ordinal',
    )
    .all(id) as Omit<ChatRecipient, 'source' | 'accountId'>[];
  return {
    id,
    source: row.source,
    accountId: row.account_id,
    nativeConversationId: row.conversation_id,
    parentId: row.parent_id,
    body: row.body,
    ...(row.source === 'slack' ? { slackComposition: draftSlackComposition(db, id, row.body) } : {}),
    ...(row.source === 'whatsapp' ? { whatsappPreparation: getWhatsappPreparation(db, id, row.revision) } : {}),
    ...(row.source === 'imessage' ? { imessagePreparation: getImessagePreparation(db, id, row.revision) } : {}),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    recipients: recipients.map((r) => ({
      ...r,
      label: cleanText(r.label),
      source: row.source,
      accountId: row.account_id,
    })),
    files: chatDraftFiles(db, id),
  };
}
export function validateDraftTarget(db: Db, target: ChatDraftTarget, validateRecipients = true): void {
  const account = requireChatAccount(db, target.source, target.accountId);
  if (target.nativeConversationId !== null)
    requireConversation(db, {
      source: target.source,
      accountId: target.accountId,
      nativeConversationId: target.nativeConversationId,
    });
  if (target.parentId !== null && (!target.nativeConversationId || !target.parentId || target.parentId.length > 512))
    throw new Error('invalid-chat-reply-target');
  if (
    !Array.isArray(target.recipients) ||
    target.recipients.length > 100 ||
    target.recipients.some((r) => !validRecipient(r, account))
  )
    throw new Error('invalid-chat-recipients');
  if (new Set(target.recipients.map((r) => r.nativeId)).size !== target.recipients.length)
    throw new Error('duplicate-chat-recipient');
  if (validateRecipients) for (const recipient of target.recipients) requireKnownChatRecipient(db, recipient);
  if (target.parentId !== null) {
    const held =
      target.nativeConversationId &&
      CHAT_ADAPTERS[target.source].followHeld(
        db,
        { source: target.source, accountId: target.accountId, nativeConversationId: target.nativeConversationId },
        target.parentId,
      );
    if (!held) throw new Error('invalid-chat-reply-target');
  }
  if (!target.nativeConversationId && !target.recipients.length) throw new Error('chat-recipients-required');
}
/** Only a main-issued, held direct approval bypasses the generic directory lookup. */
export function approvedImessageDraftTarget(db: Db, request: SaveChatDraft): boolean {
  const preparation =
    request.id && request.target.source === 'imessage'
      ? getImessagePreparation(db, request.id, request.revision)
      : null;
  return (
    !!preparation &&
    preparation.directApproved &&
    preparation.target.kind === 'direct' &&
    request.target.nativeConversationId === null &&
    request.target.recipients.length === 1 &&
    request.target.recipients[0]!.nativeId === preparation.target.address &&
    request.target.recipients[0]!.source === 'imessage' &&
    request.target.recipients[0]!.accountId === request.target.accountId
  );
}

export function saveChatDraft(db: Db, request: SaveChatDraft, now: number, prepared?: ChatRecipientProof[]): ChatDraft {
  if (
    !Number.isSafeInteger(request.revision) ||
    request.revision < 0 ||
    Buffer.byteLength(request.body, 'utf8') > CHAT_DRAFT_TEXT_BYTES
  )
    throw new Error('invalid-chat-draft');
  validateDraftTarget(db, request.target, false);
  const existingImessage =
    request.id && request.target.source === 'imessage'
      ? getImessagePreparation(db, request.id, request.revision)
      : null;
  const approvedDirect = approvedImessageDraftTarget(db, request);
  const proofs = approvedDirect ? [] : (prepared ?? prepareChatDraftRecipients(db, request.target.recipients));
  const id = db
    .transaction(() => {
      validateDraftTarget(db, request.target, false);
      if (!approvedDirect && proofs.length !== request.target.recipients.length)
        throw new Error('chat-recipient-unavailable');
      const t = {
        ...request.target,
        recipients: approvedDirect
          ? request.target.recipients
          : request.target.recipients.map((r, i) => validateChatDraftRecipientProof(db, proofs[i]!, r)),
      };
      let previous = request.id ? chatDraftRow(db, request.id) : null;
      if (request.id && !previous) throw new Error('chat-draft-missing');
      if (!request.id && t.nativeConversationId)
        previous =
          (db
            .prepare("SELECT * FROM chat_drafts WHERE account_id=? AND conversation_id=? AND coalesce(parent_id,'')=?")
            .get(t.accountId, t.nativeConversationId, t.parentId ?? '') as DraftRow | undefined) ?? null;
      if (
        previous &&
        (previous.revision !== request.revision ||
          previous.source !== t.source ||
          previous.account_id !== t.accountId ||
          previous.conversation_id !== t.nativeConversationId ||
          previous.parent_id !== t.parentId)
      )
        throw new Error('chat-draft-conflict');
      if (!previous && request.revision !== 0) throw new Error('chat-draft-conflict');
      if (t.source !== 'slack' && request.slackComposition != null) throw new Error('invalid-slack-composition');
      if (t.source !== 'whatsapp' && request.whatsappPreparation != null)
        throw new Error('invalid-whatsapp-preparation');
      if (t.source !== 'imessage' && request.imessagePreparation != null)
        throw new Error('invalid-imessage-preparation');
      const composition =
        t.source === 'slack'
          ? validateSlackComposition(
              request.body,
              request.slackComposition === undefined
                ? editSlackComposition(
                    previous?.body ?? '',
                    request.body,
                    previous ? draftSlackComposition(db, previous.id, previous.body) : null,
                  )
                : request.slackComposition,
            )
          : null;
      if (t.source === 'slack') validateSlackMentionIdentities(db, t.accountId, composition);
      const draftId = previous?.id ?? randomUUID();
      if (previous)
        db.prepare('UPDATE chat_drafts SET body=?,revision=revision+1,updated_at=? WHERE id=?').run(
          request.body,
          now,
          draftId,
        );
      else
        db.prepare(
          'INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?)',
        ).run(draftId, t.accountId, t.source, t.nativeConversationId, t.parentId, request.body, now, now);
      db.prepare('DELETE FROM chat_draft_recipients WHERE draft_id=?').run(draftId);
      if (composition)
        db.prepare(
          'INSERT INTO chat_draft_slack_compositions(draft_id,version,composition_json) VALUES(?,1,?) ON CONFLICT(draft_id) DO UPDATE SET composition_json=excluded.composition_json',
        ).run(draftId, JSON.stringify(composition));
      else db.prepare('DELETE FROM chat_draft_slack_compositions WHERE draft_id=?').run(draftId);
      if (t.source === 'whatsapp' && request.whatsappPreparation) {
        validateWhatsappPreparationTarget(
          request.whatsappPreparation,
          t.nativeConversationId,
          t.accountId,
          (previous?.revision ?? 0) + 1,
        );
        if (request.whatsappPreparation.quote) {
          if (!t.nativeConversationId) throw new Error('whatsapp-quote-changed');
          validateWhatsappQuote(db, request.whatsappPreparation.quote, t.accountId, t.nativeConversationId);
        }
        writeWhatsappPreparation(db, draftId, (previous?.revision ?? 0) + 1, request.whatsappPreparation);
      }
      if (t.source === 'imessage') {
        const nextRevision = (previous?.revision ?? 0) + 1;
        const preparation =
          request.imessagePreparation === undefined
            ? existingImessage
              ? { ...existingImessage, draftRevision: nextRevision }
              : null
            : request.imessagePreparation;
        if (preparation) {
          validateImessagePreparation(preparation);
          if (
            preparation.draftRevision !== nextRevision ||
            (preparation.target.kind === 'direct'
              ? t.nativeConversationId !== null ||
                t.recipients.length !== 1 ||
                t.recipients[0]!.nativeId !== preparation.target.address
              : t.nativeConversationId !== preparation.target.guid)
          )
            throw new Error('imessage-preparation-target-changed');
          writeImessagePreparation(db, draftId, preparation);
        } else db.prepare('DELETE FROM imessage_draft_preparations WHERE draft_id=?').run(draftId);
      }
      const add = db.prepare('INSERT INTO chat_draft_recipients VALUES(?,?,?,?,?,?)');
      t.recipients.forEach((r, ordinal) =>
        add.run(draftId, ordinal, r.nativeId, r.kind, cleanText(r.label), r.contactId),
      );
      return draftId;
    })
    .immediate();
  return getChatDraft(db, id)!;
}

function draftSlackComposition(db: Db, id: string, body: string): SlackComposition | null {
  const row = db.prepare('SELECT composition_json FROM chat_draft_slack_compositions WHERE draft_id=?').get(id) as
    { composition_json: string } | undefined;
  return row ? validateSlackComposition(body, JSON.parse(row.composition_json)) : null;
}
export function discardChatDraft(db: Db, id: string, revision: number): void {
  db.transaction(() => {
    const row = chatDraftRow(db, id);
    if (!row) return;
    requireChatAccount(db, row.source, row.account_id);
    if (row.revision !== revision) throw new Error('chat-draft-conflict');
    // File-delete triggers queue independent cleanup before the draft cascade.
    db.prepare('DELETE FROM chat_drafts WHERE id=?').run(id);
  }).immediate();
}

/** Resume the unique local draft for this actual conversation/discussion. */
export function chatDraftForConversation(
  db: Db,
  ref: import('../../shared/web/chat').SourceConversationRef,
  parentId: string | null,
): ChatDraft | null {
  requireConversation(db, ref);
  const id = db
    .prepare(
      "SELECT id FROM chat_drafts WHERE account_id=? AND source=? AND conversation_id=? AND coalesce(parent_id,'')=? LIMIT 1",
    )
    .pluck()
    .get(ref.accountId, ref.source, ref.nativeConversationId, parentId ?? '') as string | undefined;
  return id ? getChatDraft(db, id) : null;
}
