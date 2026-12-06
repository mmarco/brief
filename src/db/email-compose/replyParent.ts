import type { Db } from '../index';
import { emailComposeTarget } from './targets';

/** Same-thread rows carrying one Message-ID; drafts among them are excluded after the read. */
const CANDIDATE_LIMIT = 20;

/** Bracketed and bare spellings of one RFC Message-ID; stores keep either. */
function messageIdForms(value: string | null | undefined): [string, string] | null {
  const trimmed = value?.trim() ?? '';
  const bare = trimmed.replace(/^<([^<>]+)>$/, '$1');
  if (!bare || bare.length > 998 || /[\s<>]/.test(bare)) return null;
  return [`<${bare}>`, bare];
}

/**
 * The one held message a lossy imported draft replies to (complete-uat-ws08-compose-sending REV-08): the draft's own
 * In-Reply-To, as the provider holds it, matched against the RFC Message-ID of held, non-draft messages in the held
 * draft's account and thread. The thread index bounds the read; anything but exactly one match is null, and no other
 * message is ever chosen.
 */
export function heldReplyParent(
  db: Db,
  draftRecordId: string | null,
  inReplyTo: string | null | undefined,
): string | null {
  const forms = messageIdForms(inReplyTo);
  if (!forms || !draftRecordId) return null;
  const draft = emailComposeTarget(db, draftRecordId);
  const threadId = draft?.payload.threadId;
  if (!draft || !draft.isDraft || !threadId) return null;
  const sql =
    draft.provider === 'gmail'
      ? `SELECT m.record_id FROM gmail_messages AS m INDEXED BY gmail_thread_history
         JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id
         WHERE m.account_id=? AND m.thread_id=? AND m.record_id<>? AND r.state='live'
           AND EXISTS (SELECT 1 FROM gmail_message_headers AS h
             WHERE h.record_id=m.record_id AND lower(h.name)='message-id' AND trim(h.value) IN (?,?))
         LIMIT ${CANDIDATE_LIMIT + 1}`
      : draft.provider === 'apple-mail'
        ? `SELECT m.record_id FROM apple_mail_messages AS m INDEXED BY apple_mail_thread_history
           JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id
           WHERE m.account_id=? AND m.thread_id=? AND m.record_id<>? AND r.state='live'
             AND (trim(m.rfc_message_id) IN (?,?) OR EXISTS (SELECT 1 FROM apple_mail_message_headers AS h
               WHERE h.record_id=m.record_id AND lower(h.name)='message-id' AND trim(h.value) IN (?,?)))
           LIMIT ${CANDIDATE_LIMIT + 1}`
        : `SELECT m.record_id FROM outlook_mail_messages AS m INDEXED BY outlook_mail_thread_history
           JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id
           WHERE m.account_id=? AND m.thread_id=? AND m.held=1 AND m.record_id<>? AND r.state='live'
             AND trim(m.internet_message_id) IN (?,?)
           LIMIT ${CANDIDATE_LIMIT + 1}`;
  const rows = db
    .prepare(sql)
    .all(draft.accountId, threadId, draft.recordId, ...forms, ...(draft.provider === 'apple-mail' ? forms : [])) as {
    record_id: string;
  }[];
  // More rows than the bound cannot prove a single parent.
  if (rows.length > CANDIDATE_LIMIT) return null;
  const candidates = rows.filter(({ record_id }) => {
    const held = emailComposeTarget(db, record_id);
    return (
      !!held &&
      !held.isDraft &&
      held.accountId === draft.accountId &&
      held.generation === draft.generation &&
      held.provider === draft.provider
    );
  });
  return candidates.length === 1 ? candidates[0]!.record_id : null;
}
