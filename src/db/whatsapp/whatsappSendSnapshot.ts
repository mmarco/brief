import type { Db } from '../index';
import { getChatDraft } from '../chat/chatDrafts';
import { draftFileRow } from '../chat/chatDraftFiles';
import { getWhatsappPreparation } from './whatsappSendPreparationStore';
import type {
  WhatsappCreateGroupSnapshot,
  WhatsappFrozenFile,
  WhatsappSendSnapshot,
} from '../../shared/web/whatsappSend';

export interface WhatsappSnapshotBinding {
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
}

function verifiedFiles(
  db: Db,
  draftId: string,
  accountId: string,
  draftFiles: Array<{ id: string }>,
  inspectedFiles: WhatsappFrozenFile[],
): WhatsappFrozenFile[] {
  if (draftFiles.length !== inspectedFiles.length) throw new Error('whatsapp-file-not-ready');
  return draftFiles.map((file, index) => {
    const inspected = inspectedFiles[index];
    const row = draftFileRow(db, file.id);
    if (
      !inspected ||
      !row ||
      row.account_id !== accountId ||
      row.draft_id !== draftId ||
      row.state !== 'ready' ||
      row.id !== inspected.id ||
      row.digest !== inspected.sha256 ||
      row.bytes !== inspected.bytes ||
      row.filename !== inspected.filename
    )
      throw new Error('whatsapp-file-not-ready');
    return inspected;
  });
}

/** Read-only file presentation before the first Send also works for ordinary chats without a saved preparation. */
export function whatsappFilePreviewSnapshot(
  db: Db,
  draftId: string,
  revision: number,
  binding: WhatsappSnapshotBinding,
  inspectedFiles: WhatsappFrozenFile[],
): WhatsappSendSnapshot {
  const draft = getChatDraft(db, draftId);
  const preparation = getWhatsappPreparation(db, draftId, revision);
  if (
    !draft ||
    draft.source !== 'whatsapp' ||
    draft.accountId !== binding.accountId ||
    draft.revision !== revision ||
    preparation?.group
  )
    throw new Error('whatsapp-send-draft-changed');
  const targetJid = draft.nativeConversationId ?? preparation?.conversationJid;
  if (!targetJid) throw new Error('whatsapp-send-target-unverified');
  return {
    draftId,
    revision,
    accountId: binding.accountId,
    accountJid: binding.accountJid,
    accountGeneration: binding.accountGeneration,
    storeBinding: binding.storeBinding,
    targetJid,
    text: draft.body,
    quote: preparation?.quote ?? null,
    mentions: preparation?.mentions ?? [],
    files: verifiedFiles(db, draftId, binding.accountId, draft.files, inspectedFiles),
  };
}

export function whatsappSendSnapshot(
  db: Db,
  draftId: string,
  revision: number,
  binding: WhatsappSnapshotBinding,
  inspectedFiles: WhatsappFrozenFile[],
): WhatsappSendSnapshot {
  const draft = getChatDraft(db, draftId);
  const preparation = getWhatsappPreparation(db, draftId, revision);
  if (!draft || draft.source !== 'whatsapp' || draft.accountId !== binding.accountId || draft.revision !== revision)
    throw new Error('whatsapp-send-draft-changed');
  if (!preparation || preparation.group) throw new Error('whatsapp-send-unprepared');
  const targetJid = draft.nativeConversationId ?? preparation.conversationJid;
  if (!targetJid) throw new Error('whatsapp-send-target-unverified');
  const files = verifiedFiles(db, draftId, binding.accountId, draft.files, inspectedFiles);
  return {
    draftId,
    revision,
    accountId: binding.accountId,
    accountJid: binding.accountJid,
    accountGeneration: binding.accountGeneration,
    storeBinding: binding.storeBinding,
    targetJid,
    text: draft.body,
    quote: preparation.quote,
    mentions: preparation.mentions,
    files,
  };
}

export function whatsappGroupSnapshot(
  db: Db,
  draftId: string,
  revision: number,
  binding: WhatsappSnapshotBinding,
): WhatsappCreateGroupSnapshot {
  const draft = getChatDraft(db, draftId);
  const preparation = getWhatsappPreparation(db, draftId, revision);
  if (
    !draft ||
    draft.source !== 'whatsapp' ||
    draft.accountId !== binding.accountId ||
    draft.revision !== revision ||
    draft.nativeConversationId ||
    !preparation?.group
  )
    throw new Error('whatsapp-send-group-changed');
  return {
    kind: 'create-group',
    draftId,
    revision,
    accountId: binding.accountId,
    accountJid: binding.accountJid,
    accountGeneration: binding.accountGeneration,
    storeBinding: binding.storeBinding,
    name: preparation.group.name,
    members: preparation.group.members,
  };
}
