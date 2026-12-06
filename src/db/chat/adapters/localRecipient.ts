import type { Db } from '../../index';
import type { ChatRecipient } from '../../../shared/web/chat';
import type { ChatSourceAdapter, RecipientWitness } from './types';

/** iMessage and WhatsApp store the same bounded member/record witness shapes. */
export function localRecipientProof(
  db: Db,
  recipient: ChatRecipient,
  adapter: ChatSourceAdapter,
): RecipientWitness | undefined {
  const a = recipient.accountId,
    n = recipient.nativeId;
  const native = adapter.recipientNativeColumn,
    chat = adapter.recipientChatColumn,
    source = adapter.source;
  const member = db
    .prepare(
      `SELECT 'member' kind,${chat} id,ordinal,0 revision FROM ${source}_chat_members WHERE account_id=? AND ${native}=? AND kind=? LIMIT 1`,
    )
    .get(a, n, recipient.kind) as RecipientWitness | undefined;
  return (
    member ??
    (db
      .prepare(
        `SELECT 'record' kind,p.record_id id,p.ordinal,r.revision FROM ${source}_message_participants p JOIN ${source}_messages m USING(record_id) JOIN source_records r ON r.id=p.record_id WHERE m.account_id=? AND p.${native}=? AND p.kind=? AND p.is_self=0 LIMIT 1`,
      )
      .get(a, n, recipient.kind) as RecipientWitness | undefined)
  );
}

export function localRecipientProofValid(
  db: Db,
  recipient: ChatRecipient,
  witness: RecipientWitness,
  adapter: ChatSourceAdapter,
): boolean {
  const a = recipient.accountId,
    n = recipient.nativeId;
  const native = adapter.recipientNativeColumn,
    chat = adapter.recipientChatColumn,
    source = adapter.source;
  if (
    db
      .prepare(
        `SELECT 1 FROM ${source}_message_participants p JOIN ${source}_messages m USING(record_id) WHERE p.${native}=? AND p.is_self=1 AND m.account_id=? LIMIT 1`,
      )
      .get(n, a)
  )
    return false;
  if (adapter.recipientStoreOwn(db, a, n)) return false;
  if (witness.kind === 'member')
    return !!db
      .prepare(
        `SELECT 1 FROM ${source}_chat_members WHERE account_id=? AND ${chat}=? AND ordinal=? AND ${native}=? AND kind=?`,
      )
      .get(a, witness.id, witness.ordinal, n, recipient.kind);
  if (witness.kind === 'record')
    return !!db
      .prepare(
        `SELECT 1 FROM ${source}_message_participants p JOIN ${source}_messages m USING(record_id) JOIN source_records s ON s.id=p.record_id WHERE p.record_id=? AND p.ordinal=? AND m.account_id=? AND s.revision=? AND p.${native}=? AND p.kind=? AND p.is_self=0`,
      )
      .get(witness.id, witness.ordinal, a, witness.revision, n, recipient.kind);
  return false;
}
