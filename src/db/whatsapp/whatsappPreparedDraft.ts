import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { CHAT_DRAFT_TEXT_BYTES, type ChatDraft, type ChatRecipient } from '../../shared/web/chat';
import type { WhatsappRecipientProof } from '../../shared/web/whatsappSend';
import { getChatDraft, chatDraftRow, saveChatDraft } from '../chat/chatDrafts';
import { prepareChatDraftRecipients, validateChatDraftRecipientProof } from '../chat/chatRecipients';
import { requireChatAccount } from '../chat/chatLocalState';
import {
  getWhatsappPreparation,
  validateWhatsappPreparationTarget,
  writeWhatsappPreparation,
} from './whatsappSendPreparationStore';
import { getWhatsappBatch } from './whatsappSendReads';

export interface WhatsappDraftBinding {
  accountId: string;
  accountGeneration: number;
  storeBinding: string;
}

const same = (proof: WhatsappRecipientProof, binding: WhatsappDraftBinding): boolean =>
  proof.accountId === binding.accountId &&
  proof.accountGeneration === binding.accountGeneration &&
  proof.storeBinding === binding.storeBinding;

/** A verified, still-unimported direct target stays private local preparation. */
export function createWhatsappPendingDraft(
  db: Db,
  proof: WhatsappRecipientProof,
  binding: WhatsappDraftBinding,
  now: number,
): ChatDraft {
  if (proof.proofKind !== 'new-number' || !same(proof, binding) || proof.draftRevision !== 1 || !proof.normalizedPhone)
    throw new Error('whatsapp-recipient-stale');
  const id = randomUUID();
  const result = db
    .transaction(() => {
      requireChatAccount(db, 'whatsapp', binding.accountId);
      const aliases = [...new Set(proof.verifiedAliases)];
      const held = db
        .prepare(
          `SELECT chat_jid FROM whatsapp_chats WHERE account_id=? AND kind='direct' AND chat_jid IN (${aliases.map(() => '?').join(',')})`,
        )
        .all(binding.accountId, ...aliases) as { chat_jid: string }[];
      if (held.length > 1) throw new Error('whatsapp-recipient-conflict');
      if (held[0]) {
        const existing = db
          .prepare('SELECT id FROM chat_drafts WHERE account_id=? AND conversation_id=? AND parent_id IS NULL')
          .get(binding.accountId, held[0].chat_jid) as { id: string } | undefined;
        if (existing) return existing.id;
        return saveChatDraft(
          db,
          {
            revision: 0,
            target: {
              source: 'whatsapp',
              accountId: binding.accountId,
              nativeConversationId: held[0].chat_jid,
              parentId: null,
              recipients: [],
            },
            body: '',
            whatsappPreparation: {
              version: 1,
              recipientProofs: [],
              conversationJid: held[0].chat_jid,
              group: null,
              quote: null,
              mentions: [],
            },
          },
          now,
        ).id;
      }
      const preparation = {
        version: 1 as const,
        recipientProofs: [proof],
        conversationJid: proof.verifiedJid,
        group: null,
        quote: null,
        mentions: [],
      };
      validateWhatsappPreparationTarget(preparation, null, binding.accountId, 1);
      db.prepare(
        'INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES(?,?,?,NULL,NULL,?,1,?,?)',
      ).run(id, binding.accountId, 'whatsapp', '', now, now);
      writeWhatsappPreparation(db, id, 1, preparation);
      return id;
    })
    .immediate();
  return getChatDraft(db, result)!;
}

/** A local Contact selection keeps its exact held witness; a group remains a separate explicit action. */
export function createWhatsappHeldDraft(
  db: Db,
  recipients: ChatRecipient[],
  groupName: string | null,
  binding: WhatsappDraftBinding,
  now: number,
): ChatDraft {
  if (
    !recipients.length ||
    recipients.length > 32 ||
    (groupName !== null && (recipients.length < 2 || !groupName.trim()))
  )
    throw new Error('invalid-whatsapp-recipients');
  requireChatAccount(db, 'whatsapp', binding.accountId);
  if (recipients.some((recipient) => recipient.source !== 'whatsapp' || recipient.accountId !== binding.accountId))
    throw new Error('whatsapp-recipient-stale');
  const held = prepareChatDraftRecipients(db, recipients);
  const proofs: WhatsappRecipientProof[] = held.map(({ recipient, witness }) => ({
    proofKind: 'held',
    ...binding,
    selectedIdentity: recipient.nativeId,
    normalizedPhone: null,
    verifiedJid: recipient.nativeId,
    verifiedAliases: [],
    draftRevision: 1,
    verifiedAt: now,
    localRecipient: recipient,
    localWitness: witness,
  }));
  const preparation = {
    version: 1 as const,
    recipientProofs: proofs,
    conversationJid: groupName ? null : proofs[0]!.verifiedJid,
    group: groupName ? { name: groupName.trim(), members: proofs.map((proof) => proof.verifiedJid) } : null,
    quote: null,
    mentions: [],
  };
  return saveChatDraft(
    db,
    {
      revision: 0,
      target: {
        source: 'whatsapp',
        accountId: binding.accountId,
        nativeConversationId: null,
        parentId: null,
        recipients,
      },
      body: '',
      whatsappPreparation: preparation,
    },
    now,
    held,
  );
}

/** Edits carry only the DB-held proof, never a renderer-supplied replacement. */
export function saveWhatsappPendingDraft(
  db: Db,
  request: { draftId: string; revision: number; body: string },
  binding: WhatsappDraftBinding,
  now: number,
): ChatDraft {
  if (
    !Number.isSafeInteger(request.revision) ||
    request.revision < 1 ||
    Buffer.byteLength(request.body, 'utf8') > CHAT_DRAFT_TEXT_BYTES
  )
    throw new Error('invalid-chat-draft');
  db.transaction(() => {
    requireChatAccount(db, 'whatsapp', binding.accountId);
    const row = chatDraftRow(db, request.draftId);
    if (
      !row ||
      row.source !== 'whatsapp' ||
      row.account_id !== binding.accountId ||
      row.conversation_id ||
      row.parent_id
    )
      throw new Error('whatsapp-send-draft-changed');
    if (row.revision !== request.revision) throw new Error('chat-draft-conflict');
    const preparation = getWhatsappPreparation(db, request.draftId, row.revision);
    if (!preparation || preparation.quote || !preparation.recipientProofs.length)
      throw new Error('whatsapp-send-unprepared');
    for (const proof of preparation.recipientProofs) {
      if (!same(proof, binding) || proof.draftRevision !== row.revision) throw new Error('whatsapp-recipient-stale');
      if (proof.proofKind === 'held')
        validateChatDraftRecipientProof(
          db,
          { recipient: proof.localRecipient, witness: proof.localWitness },
          proof.localRecipient,
        );
    }
    const next = {
      ...preparation,
      recipientProofs: preparation.recipientProofs.map((proof) => ({ ...proof, draftRevision: row.revision + 1 })),
    };
    validateWhatsappPreparationTarget(next, null, binding.accountId, row.revision + 1);
    db.prepare('UPDATE chat_drafts SET body=?,revision=revision+1,updated_at=? WHERE id=?').run(
      request.body,
      now,
      request.draftId,
    );
    writeWhatsappPreparation(db, request.draftId, row.revision + 1, next);
  }).immediate();
  return getChatDraft(db, request.draftId)!;
}

/** A confirmed Create group converts the retained local draft; first Send remains a later action. */
export function bindWhatsappCreatedGroupDraft(db: Db, accountId: string, batchId: string, now: number): ChatDraft {
  const draftId = db
    .transaction(() => {
      requireChatAccount(db, 'whatsapp', accountId);
      const batch = getWhatsappBatch(db, accountId, batchId);
      const operation = batch?.operations[0];
      if (
        !batch ||
        operation?.kind !== 'create-group' ||
        operation.state !== 'sent' ||
        !operation.groupResult ||
        operation.groupResult.groupJid !== operation.nativeMessageId
      )
        throw new Error('whatsapp-send-group-unconfirmed');
      const row = chatDraftRow(db, batch.draftId);
      if (!row || row.account_id !== accountId || row.source !== 'whatsapp')
        throw new Error('whatsapp-send-draft-changed');
      if (row.conversation_id === operation.groupResult.groupJid) return row.id;
      if (row.revision < batch.revision || row.conversation_id || row.parent_id)
        throw new Error('whatsapp-send-draft-changed');
      const preparation = getWhatsappPreparation(db, row.id, row.revision);
      if (!preparation?.group || preparation.group.name.trim() === '') throw new Error('whatsapp-send-group-changed');
      const next = {
        version: 1 as const,
        recipientProofs: [],
        conversationJid: operation.groupResult.groupJid,
        group: null,
        quote: null,
        mentions: [],
      };
      validateWhatsappPreparationTarget(next, operation.groupResult.groupJid, accountId, row.revision + 1);
      db.prepare('UPDATE chat_drafts SET conversation_id=?,revision=revision+1,updated_at=? WHERE id=?').run(
        operation.groupResult.groupJid,
        now,
        row.id,
      );
      db.prepare('DELETE FROM chat_draft_recipients WHERE draft_id=?').run(row.id);
      writeWhatsappPreparation(db, row.id, row.revision + 1, next);
      return row.id;
    })
    .immediate();
  return getChatDraft(db, draftId)!;
}

/** A user-selected existing group is a new target choice, never proof that Create group succeeded. */
export function bindWhatsappChosenGroupDraft(db: Db, accountId: string, batchId: string, now: number): ChatDraft {
  const draftId = db
    .transaction(() => {
      requireChatAccount(db, 'whatsapp', accountId);
      const batch = getWhatsappBatch(db, accountId, batchId);
      const operation = batch?.operations[0];
      const target = operation?.userSelectedGroupJid;
      if (!batch || operation?.kind !== 'create-group' || operation.state !== 'uncertain' || !target)
        throw new Error('whatsapp-send-group-selection-missing');
      const row = chatDraftRow(db, batch.draftId);
      if (
        !row ||
        row.source !== 'whatsapp' ||
        row.account_id !== accountId ||
        row.revision < batch.revision ||
        row.conversation_id ||
        row.parent_id
      )
        throw new Error('whatsapp-send-draft-changed');
      const preparation = getWhatsappPreparation(db, row.id, row.revision);
      if (!preparation?.group) throw new Error('whatsapp-send-group-changed');
      const next = {
        version: 1 as const,
        recipientProofs: [],
        conversationJid: target,
        group: null,
        quote: null,
        mentions: [],
      };
      validateWhatsappPreparationTarget(next, target, accountId, row.revision + 1);
      db.prepare('UPDATE chat_drafts SET conversation_id=?,revision=revision+1,updated_at=? WHERE id=?').run(
        target,
        now,
        row.id,
      );
      db.prepare('DELETE FROM chat_draft_recipients WHERE draft_id=?').run(row.id);
      writeWhatsappPreparation(db, row.id, row.revision + 1, next);
      return row.id;
    })
    .immediate();
  return getChatDraft(db, draftId)!;
}

export function validateWhatsappGroupDraftProofs(
  db: Db,
  draftId: string,
  revision: number,
  binding: WhatsappDraftBinding,
): void {
  const row = chatDraftRow(db, draftId);
  const preparation = getWhatsappPreparation(db, draftId, revision);
  if (
    !row ||
    row.source !== 'whatsapp' ||
    row.account_id !== binding.accountId ||
    row.revision !== revision ||
    row.conversation_id ||
    !preparation?.group ||
    preparation.recipientProofs.length !== preparation.group.members.length
  )
    throw new Error('whatsapp-send-group-changed');
  preparation.recipientProofs.forEach((proof, index) => {
    if (
      proof.proofKind !== 'held' ||
      !same(proof, binding) ||
      proof.draftRevision !== revision ||
      proof.verifiedJid !== preparation.group!.members[index]
    )
      throw new Error('whatsapp-recipient-stale');
    validateChatDraftRecipientProof(
      db,
      { recipient: proof.localRecipient, witness: proof.localWitness },
      proof.localRecipient,
    );
  });
}
