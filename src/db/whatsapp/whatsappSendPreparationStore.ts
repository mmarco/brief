/** Revision-scoped storage shared by the draft owner and WhatsApp preparation actions. */
import type { Db } from '../index';
import type { WhatsappDraftPreparation } from '../../shared/web/whatsappSend';

const jid = (value: string): boolean => /^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid|g\.us)$/.test(value);

export function validateWhatsappPreparation(preparation: WhatsappDraftPreparation): void {
  if (
    preparation.version !== 1 ||
    !Array.isArray(preparation.recipientProofs) ||
    !Array.isArray(preparation.mentions) ||
    preparation.recipientProofs.length > 32 ||
    preparation.mentions.length > 32 ||
    (preparation.conversationJid !== null && !jid(preparation.conversationJid))
  )
    throw new Error('invalid-whatsapp-preparation');
  const group = preparation.group;
  if (
    group &&
    (typeof group.name !== 'string' ||
      !group.name.trim() ||
      Buffer.byteLength(group.name, 'utf8') > 256 ||
      !Array.isArray(group.members) ||
      !group.members.length ||
      group.members.length > 32 ||
      group.members.some((member) => !jid(member)) ||
      new Set(group.members).size !== group.members.length)
  )
    throw new Error('invalid-whatsapp-group');
  if (group && preparation.conversationJid) throw new Error('invalid-whatsapp-preparation');
  if (
    preparation.recipientProofs.some(
      (proof) =>
        !jid(proof.verifiedJid) ||
        !Number.isSafeInteger(proof.accountGeneration) ||
        !Number.isSafeInteger(proof.draftRevision) ||
        !Number.isSafeInteger(proof.verifiedAt),
    )
  )
    throw new Error('invalid-whatsapp-recipient-proof');
  if (Buffer.byteLength(JSON.stringify(preparation), 'utf8') > 128 * 1024)
    throw new Error('invalid-whatsapp-preparation');
}

/** A held conversation fixes the target; a pending direct target needs its own reviewed proof. */
export function validateWhatsappPreparationTarget(
  preparation: WhatsappDraftPreparation,
  conversationId: string | null,
  accountId: string,
  revision: number,
): void {
  validateWhatsappPreparation(preparation);
  if (conversationId) {
    if (preparation.conversationJid !== conversationId || preparation.group)
      throw new Error('whatsapp-send-target-changed');
  } else if (
    preparation.conversationJid &&
    !preparation.recipientProofs.some(
      (proof) =>
        proof.verifiedJid === preparation.conversationJid &&
        proof.accountId === accountId &&
        proof.draftRevision === revision,
    )
  )
    throw new Error('whatsapp-send-target-changed');
  if (preparation.recipientProofs.some((proof) => proof.accountId !== accountId || proof.draftRevision !== revision))
    throw new Error('whatsapp-recipient-proof-mismatch');
}

export function writeWhatsappPreparation(
  db: Db,
  draftId: string,
  revision: number,
  preparation: WhatsappDraftPreparation,
): void {
  validateWhatsappPreparation(preparation);
  db.prepare(
    `INSERT INTO whatsapp_draft_preparations(draft_id,revision,preparation_json) VALUES(?,?,?)
    ON CONFLICT(draft_id) DO UPDATE SET revision=excluded.revision,preparation_json=excluded.preparation_json`,
  ).run(draftId, revision, JSON.stringify(preparation));
  db.prepare('DELETE FROM whatsapp_recipient_proofs WHERE draft_id=?').run(draftId);
  const put = db.prepare('INSERT INTO whatsapp_recipient_proofs(draft_id,ordinal,proof_json) VALUES(?,?,?)');
  preparation.recipientProofs.forEach((proof, ordinal) => put.run(draftId, ordinal, JSON.stringify(proof)));
}

export function getWhatsappPreparation(db: Db, draftId: string, revision: number): WhatsappDraftPreparation | null {
  const row = db
    .prepare('SELECT preparation_json FROM whatsapp_draft_preparations WHERE draft_id=? AND revision=?')
    .get(draftId, revision) as { preparation_json: string } | undefined;
  return row ? (JSON.parse(row.preparation_json) as WhatsappDraftPreparation) : null;
}
