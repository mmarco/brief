/** Exact saved composition and native destination facts become an immutable batch input. */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { chatDraftRow, getChatDraft } from '../chat/chatDrafts';
import { draftFileRow } from '../chat/chatDraftFiles';
import { validateImessageStoreBinding, type ImessageStoreBinding } from './imessageSendAttempts';
import { getImessagePreparation, writeImessagePreparation } from './imessageSendPreparation';
import { validateImessagePreparation, validateImessageSnapshot } from '../../shared/web/imessageCompose';
import type { ChatDraft } from '../../shared/web/chat';
import type {
  ImessageDraftPreparation,
  ImessageFrozenFile,
  ImessageSendSnapshot,
  ImessageSendService,
} from '../../shared/web/imessageSend';

export function prepareImessageDirectDraft(
  db: Db,
  input: { accountId: string; address: string; service: ImessageSendService; region?: string },
  binding: ImessageStoreBinding,
  now: number,
): ChatDraft {
  validateImessageStoreBinding(db, binding);
  if (binding.accountId !== input.accountId) throw new Error('imessage-account-changed');
  // Main supplies the region-aware E.164 conversion for typed phone numbers.
  const address = input.address.trim().includes('@') ? input.address.trim().toLowerCase() : input.address.trim();
  const preparation: ImessageDraftPreparation = {
    version: 1,
    draftRevision: 1,
    target: { kind: 'direct', address },
    service: input.service,
    directApproved: true,
  };
  validateImessagePreparation(preparation);
  const id = randomUUID();
  db.transaction(() => {
    validateImessageStoreBinding(db, binding);
    db.prepare(
      `INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at)
      VALUES(? ,?,'imessage',NULL,NULL,'',1,?,?)`,
    ).run(id, input.accountId, now, now);
    db.prepare(
      `INSERT INTO chat_draft_recipients(draft_id,ordinal,native_id,kind,label,contact_id)
      VALUES(?,0,?,?,?,NULL)`,
    ).run(id, address, address.includes('@') ? 'email' : 'phone', address);
    writeImessagePreparation(db, id, preparation);
  }).immediate();
  return getChatDraft(db, id)!;
}

export function saveImessagePreparation(
  db: Db,
  draftId: string,
  expectedRevision: number,
  preparation: ImessageDraftPreparation,
  now: number,
): ChatDraft {
  validateImessagePreparation(preparation);
  const draft = getChatDraft(db, draftId);
  if (!draft || draft.source !== 'imessage' || draft.revision !== expectedRevision)
    throw new Error('chat-draft-conflict');
  if (preparation.draftRevision !== expectedRevision + 1) throw new Error('imessage-preparation-revision');
  const expected = draft.nativeConversationId
    ? preparation.target.kind === 'conversation' && preparation.target.guid === draft.nativeConversationId
    : preparation.target.kind === 'direct' &&
      draft.recipients.length === 1 &&
      preparation.target.address === draft.recipients[0]!.nativeId;
  if (!expected) throw new Error('imessage-preparation-target-changed');
  db.transaction(() => {
    const current = chatDraftRow(db, draftId);
    if (!current || current.revision !== expectedRevision) throw new Error('chat-draft-conflict');
    db.prepare('UPDATE chat_drafts SET revision=revision+1,updated_at=? WHERE id=?').run(now, draftId);
    writeImessagePreparation(db, draftId, preparation);
  }).immediate();
  return getChatDraft(db, draftId)!;
}

export function convertImessageReplyDraft(db: Db, draftId: string, revision: number, now: number): ChatDraft {
  db.transaction(() => {
    const row = chatDraftRow(db, draftId);
    if (!row || row.source !== 'imessage' || row.revision !== revision || !row.parent_id)
      throw new Error('chat-draft-conflict');
    db.prepare('UPDATE chat_drafts SET parent_id=NULL,revision=revision+1,updated_at=? WHERE id=?').run(now, draftId);
    db.prepare('DELETE FROM imessage_draft_preparations WHERE draft_id=?').run(draftId);
  }).immediate();
  return getChatDraft(db, draftId)!;
}

export function imessageSendSnapshot(
  db: Db,
  draftId: string,
  revision: number,
  binding: ImessageStoreBinding,
  files: readonly ImessageFrozenFile[],
): ImessageSendSnapshot {
  validateImessageStoreBinding(db, binding);
  const draft = getChatDraft(db, draftId);
  if (!draft || draft.source !== 'imessage' || draft.accountId !== binding.accountId || draft.revision !== revision)
    throw new Error('chat-draft-conflict');
  if (draft.parentId) throw new Error('imessage-reply-native-only');
  if (files.length !== draft.files.length || files.some((file, index) => file.id !== draft.files[index]?.id))
    throw new Error('imessage-files-changed');
  for (const file of files) {
    const row = draftFileRow(db, file.id);
    if (
      !row ||
      row.draft_id !== draftId ||
      row.account_id !== binding.accountId ||
      row.state !== 'ready' ||
      row.bytes !== file.bytes ||
      row.digest !== file.sha256 ||
      row.filename !== file.filename ||
      row.expected_device === null ||
      row.expected_inode === null
    )
      throw new Error('imessage-file-not-ready');
  }
  const preparation = getImessagePreparation(db, draftId, revision);
  let target: ImessageSendSnapshot['target'];
  let service: ImessageSendService;
  if (draft.nativeConversationId) {
    const chat = db
      .prepare('SELECT chat_guid,row_id,service,is_group FROM imessage_chats WHERE account_id=? AND chat_guid=?')
      .get(binding.accountId, draft.nativeConversationId) as
      { chat_guid: string; row_id: number; service: string; is_group: number } | undefined;
    if (!chat || !['imessage', 'sms'].includes(chat.service.toLowerCase()))
      throw new Error('imessage-conversation-unavailable');
    const members = db
      .prepare(
        'SELECT handle,kind,value FROM imessage_chat_members WHERE account_id=? AND chat_guid=? ORDER BY ordinal',
      )
      .all(binding.accountId, chat.chat_guid) as Array<{
      handle: string;
      kind: 'email' | 'phone' | 'handle';
      value: string;
    }>;
    target = { kind: 'conversation', guid: chat.chat_guid, rowId: chat.row_id, isGroup: chat.is_group === 1, members };
    service = chat.service.toLowerCase() as ImessageSendService;
    if (
      preparation &&
      (preparation.target.kind !== 'conversation' ||
        preparation.target.guid !== chat.chat_guid ||
        preparation.service !== service)
    )
      throw new Error('imessage-preparation-changed');
  } else {
    if (
      !preparation ||
      preparation.target.kind !== 'direct' ||
      !preparation.directApproved ||
      draft.recipients.length !== 1 ||
      draft.recipients[0]!.nativeId !== preparation.target.address
    )
      throw new Error('imessage-preparation-required');
    target = preparation.target;
    service = preparation.service;
  }
  const snapshot: ImessageSendSnapshot = {
    accountId: binding.accountId,
    draftId,
    revision,
    accountGeneration: binding.accountGeneration,
    storeIdentity: binding.storeIdentity,
    target,
    service,
    body: draft.body,
    files: [...files],
  };
  validateImessageSnapshot(snapshot);
  return snapshot;
}
