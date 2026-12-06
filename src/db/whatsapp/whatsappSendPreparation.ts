/** Saving source-specific preparation advances the draft's revision atomically. */
import type { Db } from '../index';
import type { ChatDraft } from '../../shared/web/chat';
import type { WhatsappDraftPreparation } from '../../shared/web/whatsappSend';
import { chatDraftRow, getChatDraft } from '../chat/chatDrafts';
import { requireChatAccount } from '../chat/chatLocalState';
import { validateWhatsappPreparationTarget, writeWhatsappPreparation } from './whatsappSendPreparationStore';
import { validateWhatsappQuote } from './whatsappReplyTarget';
import { validateChatDraftRecipientProof } from '../chat/chatRecipients';

export function saveWhatsappPreparation(
  db: Db,
  draftId: string,
  expectedRevision: number,
  preparation: WhatsappDraftPreparation,
  now: number,
): ChatDraft {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('invalid-whatsapp-preparation-time');
  db.transaction(() => {
    const row = chatDraftRow(db, draftId);
    if (!row || row.source !== 'whatsapp') throw new Error('chat-draft-missing');
    requireChatAccount(db, 'whatsapp', row.account_id);
    if (row.revision !== expectedRevision) throw new Error('chat-draft-conflict');
    const revision = expectedRevision + 1;
    validateWhatsappPreparationTarget(preparation, row.conversation_id, row.account_id, revision);
    for (const proof of preparation.recipientProofs) {
      if (proof.proofKind !== 'held') continue;
      if (
        proof.localRecipient.source !== 'whatsapp' ||
        proof.localRecipient.accountId !== row.account_id ||
        proof.localRecipient.nativeId !== proof.selectedIdentity ||
        proof.verifiedJid !== proof.selectedIdentity ||
        proof.normalizedPhone !== null ||
        proof.verifiedAliases.length !== 0
      )
        throw new Error('whatsapp-recipient-unavailable');
      validateChatDraftRecipientProof(
        db,
        { recipient: proof.localRecipient, witness: proof.localWitness },
        proof.localRecipient,
      );
    }
    if (preparation.quote) {
      if (!row.conversation_id) throw new Error('whatsapp-quote-changed');
      validateWhatsappQuote(db, preparation.quote, row.account_id, row.conversation_id);
    }
    db.prepare('UPDATE chat_drafts SET revision=?,updated_at=? WHERE id=?').run(revision, now, draftId);
    writeWhatsappPreparation(db, draftId, revision, preparation);
  }).immediate();
  return getChatDraft(db, draftId)!;
}
