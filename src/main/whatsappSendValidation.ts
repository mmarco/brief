import { toE164 } from '../shared/node/phone';
import type { WhatsappRecipientCheckInput, WhatsappRecipientCheckResult } from '../connectors/whatsapp/send-protocol';
import type { WhatsappRecipientProof, WhatsappSendSnapshot } from '../shared/web/whatsappSend';
import type { Db } from '../db';
import { validateWhatsappQuote } from '../db/whatsapp/whatsappReplyTarget';
import { chatDraftRow } from '../db/chat/chatDrafts';
import { getWhatsappPreparation, validateWhatsappPreparationTarget } from '../db/whatsapp/whatsappSendPreparationStore';
import { validateChatDraftRecipientProof } from '../db/chat/chatRecipients';
import { isDeepStrictEqual } from 'node:util';
// Compatibility export; callers that read catalog facts belong on the DB/reader worker lane.
export { findVerifiedWhatsappDirect } from '../db/whatsapp/whatsappDirectAliases';

interface WhatsappBinding {
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
  draftRevision: number;
}

export interface WhatsappVerificationContext extends WhatsappBinding {
  selectedIdentity: string;
  region: string;
  helper: {
    verifyRecipients(
      input: WhatsappRecipientCheckInput,
      options: { signal?: AbortSignal },
    ): Promise<WhatsappRecipientCheckResult>;
  };
  current: () => WhatsappBinding | Promise<WhatsappBinding>;
  now: () => number;
  signal?: AbortSignal;
}

const jid = (value: string): boolean => /^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid)$/.test(value);
const sameBinding = (a: WhatsappBinding, b: WhatsappBinding): boolean =>
  a.accountId === b.accountId &&
  a.accountJid === b.accountJid &&
  a.accountGeneration === b.accountGeneration &&
  a.storeBinding === b.storeBinding &&
  a.draftRevision === b.draftRevision;

/** Caller invokes this only for an explicit Continue; helper ownership belongs to backfill. */
export async function verifyWhatsappRecipients(
  input: WhatsappRecipientCheckInput,
  context: WhatsappVerificationContext,
): Promise<WhatsappRecipientProof[]> {
  const normalized = toE164(`+${input.phone}`, context.region);
  if (
    !normalized ||
    normalized !== `+${input.phone}` ||
    input.accountJid !== context.accountJid ||
    input.storeBinding !== context.storeBinding ||
    !Number.isSafeInteger(context.accountGeneration) ||
    !Number.isSafeInteger(context.draftRevision) ||
    context.signal?.aborted
  )
    throw new Error('whatsapp-recipient-stale');
  const selected = context.selectedIdentity;
  if (selected !== normalized && !jid(selected)) throw new Error('whatsapp-recipient-conflict');
  if (!sameBinding(context, await context.current())) throw new Error('whatsapp-recipient-stale');
  const result = await context.helper.verifyRecipients(input, context.signal ? { signal: context.signal } : {});
  if (context.signal?.aborted || !sameBinding(context, await context.current()))
    throw new Error('whatsapp-recipient-stale');
  if (
    result.protocolVersion !== input.protocolVersion ||
    result.accountJid !== input.accountJid ||
    result.storeBinding !== input.storeBinding ||
    result.phone !== input.phone
  )
    throw new Error('whatsapp-recipient-conflict');
  if (!result.verified || !result.targetJid) throw new Error('whatsapp-recipient-unavailable');
  const pn = `${input.phone}@s.whatsapp.net`;
  if (
    !jid(result.targetJid) ||
    (result.phoneJid && result.phoneJid !== pn) ||
    (result.targetJid.endsWith('@s.whatsapp.net') && result.targetJid !== pn)
  )
    throw new Error('whatsapp-recipient-conflict');
  if (result.targetJid.endsWith('@lid') && result.phoneJid !== pn) throw new Error('whatsapp-recipient-conflict');
  const aliases = [...new Set([result.targetJid, ...(result.phoneJid ? [result.phoneJid] : [])])];
  if (selected !== normalized && !aliases.includes(selected)) throw new Error('whatsapp-recipient-conflict');
  return [
    {
      proofKind: 'new-number',
      accountId: context.accountId,
      accountGeneration: context.accountGeneration,
      storeBinding: context.storeBinding,
      selectedIdentity: selected,
      normalizedPhone: normalized,
      verifiedJid: result.targetJid,
      verifiedAliases: aliases,
      draftRevision: context.draftRevision,
      verifiedAt: context.now(),
    },
  ];
}

export interface WhatsappExecutionContext extends Omit<WhatsappVerificationContext, 'selectedIdentity'> {}

export interface WhatsappValidatedSnapshot extends WhatsappSendSnapshot {
  recipientProof: WhatsappRecipientProof | null;
}

/** Worker-side final local check. A helper recheck is owned by the dispatch turn in Task 6. */
export async function validateWhatsappSend(
  db: Db,
  snapshot: WhatsappSendSnapshot,
  context: WhatsappExecutionContext,
): Promise<WhatsappValidatedSnapshot> {
  const frozenBinding = {
    accountId: snapshot.accountId,
    accountJid: snapshot.accountJid,
    accountGeneration: snapshot.accountGeneration,
    storeBinding: snapshot.storeBinding,
    draftRevision: snapshot.revision,
  };
  if (
    context.signal?.aborted ||
    !sameBinding(frozenBinding, context) ||
    !sameBinding(frozenBinding, await context.current())
  )
    throw new Error('whatsapp-send-stale');
  const draft = chatDraftRow(db, snapshot.draftId);
  if (
    !draft ||
    draft.source !== 'whatsapp' ||
    draft.account_id !== snapshot.accountId ||
    draft.revision !== snapshot.revision
  )
    throw new Error('whatsapp-send-draft-changed');
  const preparation = getWhatsappPreparation(db, snapshot.draftId, snapshot.revision);
  if (!preparation) throw new Error('whatsapp-send-unprepared');
  validateWhatsappPreparationTarget(preparation, draft.conversation_id, snapshot.accountId, snapshot.revision);
  if (
    draft.body !== snapshot.text ||
    !isDeepStrictEqual(preparation.quote, snapshot.quote) ||
    !isDeepStrictEqual(preparation.mentions, snapshot.mentions)
  )
    throw new Error('whatsapp-send-draft-changed');
  if (snapshot.quote) validateWhatsappQuote(db, snapshot.quote, snapshot.accountId, snapshot.targetJid);
  if (draft.conversation_id) {
    if (draft.conversation_id !== snapshot.targetJid || preparation.conversationJid !== snapshot.targetJid)
      throw new Error('whatsapp-send-target-changed');
    return { ...snapshot, recipientProof: null };
  }
  const proof = preparation.recipientProofs.find((candidate) => candidate.verifiedJid === snapshot.targetJid);
  if (!proof || preparation.conversationJid !== snapshot.targetJid) throw new Error('whatsapp-send-target-changed');
  if (proof.proofKind === 'held') {
    validateChatDraftRecipientProof(
      db,
      { recipient: proof.localRecipient, witness: proof.localWitness },
      proof.localRecipient,
    );
  } else {
    if (!proof.normalizedPhone) throw new Error('whatsapp-recipient-unavailable');
    const refreshed = await verifyWhatsappRecipients(
      {
        protocolVersion: 1,
        accountJid: snapshot.accountJid,
        storeBinding: snapshot.storeBinding,
        phone: proof.normalizedPhone.slice(1),
      },
      { ...context, selectedIdentity: proof.selectedIdentity },
    );
    if (
      refreshed[0]?.verifiedJid !== proof.verifiedJid ||
      !isDeepStrictEqual(refreshed[0]?.verifiedAliases, proof.verifiedAliases)
    )
      throw new Error('whatsapp-recipient-conflict');
  }
  if (context.signal?.aborted || !sameBinding(context, await context.current())) throw new Error('whatsapp-send-stale');
  return { ...snapshot, recipientProof: proof };
}
