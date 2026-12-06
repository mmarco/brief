import type { Db } from '../index';
import { getEmailAttempt } from './attempts';
import { readEmailDraft, requireEmailAccount } from './drafts';
import type { PrivateEmailDraft } from './types';

/** At most four accepted Gmail attempts whose exact receipt already has acquired Sent proof. */
export function acceptedGmailAttemptIdsForAccount(db: Db, accountId: string, limit: number): string[] {
  const bound = Math.max(0, Math.min(4, Math.floor(limit)));
  if (!bound) return [];
  return (
    db
      .prepare(
        `SELECT a.id FROM email_compose_attempts AS a INDEXED BY email_compose_attempt_recovery
         JOIN email_compose_drafts AS d ON d.id=a.draft_id AND d.account_id=a.account_id
         JOIN source_connections AS c ON c.account_id=a.account_id AND c.enabled=1 AND c.generation=d.generation
         JOIN gmail_messages AS m INDEXED BY gmail_messages_account_message ON m.account_id=a.account_id
           AND m.message_id=CASE WHEN json_valid(a.outcome_json) THEN json_extract(a.outcome_json,'$.evidence.nativeMessageId') END
         JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id
         WHERE a.account_id=? AND a.state='accepted' AND d.provider='gmail' AND d.state='active'
           AND m.provider_sent=1 AND m.provider_draft=0 AND r.state='live'
         GROUP BY a.id HAVING count(*)=1 ORDER BY a.updated_at,a.id LIMIT ?`,
      )
      .all(accountId, bound) as { id: string }[]
  ).map((row) => row.id);
}

/**
 * How far from its dispatch, either way, a lost send's Sent message may be stamped. drafts.send stamps the message at
 * send time, so the only gap between that stamp and Brief's `dispatched_at` is Gmail's clock against the Mac's: a day
 * covers any clock still on the right date, and a Mac a day or more off fails safe (the attempt stays unknown). Both
 * ends bound the walk of the account's Sent index, so a read stays two days of Sent mail however old the attempt is
 * (main's thread; startup recovery re-reads up to four unknown attempts per account). The match itself is the exact
 * RFC Message-ID.
 */
const LOST_SEND_CLOCK_SKEW_MS = 24 * 3_600_000;

/** The draft's uncertain Gmail attempt, when draft, attempt and binding share one account and generation. */
function heldGmailAttempt(db: Db, draft: PrivateEmailDraft, attemptId: string) {
  const current = readEmailDraft(db, draft.id);
  const attempt = getEmailAttempt(db, attemptId);
  const binding = attempt?.snapshot.binding;
  if (
    !current ||
    current.accountId !== draft.accountId ||
    current.generation !== draft.generation ||
    current.provider !== 'gmail' ||
    !attempt ||
    attempt.draftId !== draft.id ||
    attempt.accountId !== draft.accountId ||
    !['accepted', 'unknown', 'dispatching'].includes(attempt.state) ||
    binding?.provider !== 'gmail' ||
    binding.accountId !== draft.accountId ||
    binding.generation !== draft.generation
  )
    return null;
  try {
    requireEmailAccount(db, current);
  } catch {
    return null;
  }
  return { attempt, binding };
}

/** The Sent message API id an accepted `drafts.send` returned, as the attempt's recorded outcome holds it. */
function acceptedReceiptId(db: Db, attemptId: string): string | null {
  const row = db.prepare('SELECT outcome_json FROM email_compose_attempts WHERE id=?').get(attemptId) as
    { outcome_json: string | null } | undefined;
  if (!row?.outcome_json) return null;
  let outcome: unknown;
  try {
    outcome = JSON.parse(row.outcome_json);
  } catch {
    return null;
  }
  if (!outcome || typeof outcome !== 'object') return null;
  const accepted = outcome as { kind?: unknown; evidence?: { nativeMessageId?: unknown } | null };
  const nativeMessageId = accepted.evidence?.nativeMessageId;
  if (
    accepted.kind !== 'accepted' ||
    typeof nativeMessageId !== 'string' ||
    !nativeMessageId ||
    nativeMessageId.length > 255
  )
    return null;
  return nativeMessageId;
}

/**
 * The one message the Gmail send check may read directly (confirm-gmail-send-by-direct-read): the API id an accepted
 * attempt's receipt holds, under the same fences as the acquired check. An unknown or dispatching attempt has no
 * receipt, so it gets none and is confirmed only through acquisition.
 */
export function acceptedGmailSentMessageId(db: Db, draft: PrivateEmailDraft, attemptId: string): string | null {
  const held = heldGmailAttempt(db, draft, attemptId);
  return held?.attempt.state === 'accepted' ? acceptedReceiptId(db, attemptId) : null;
}

/**
 * Confirmation from acquisition: an accepted receipt by the Sent message's API id; an unknown or dispatching attempt,
 * which has no receipt, by the dispatched draft's RFC Message-ID (Gmail's drafts.send gives the sent message a new API
 * id; BUG-016, complete-uat-ws08-compose-sending D11). Exactly one live acquired Sent row in the same account and
 * generation; subject, thread or body never match. An accepted receipt can also be confirmed by the send check's
 * direct read of that one message (confirm-gmail-send-by-direct-read, which supersedes D11 for the status only); that
 * read stores nothing, so only acquisition creates the Sent record.
 */
export function acquiredGmailSentEvidence(
  db: Db,
  draft: PrivateEmailDraft,
  attemptId: string,
  now: number,
): { nativeMessageId: string; observedAt: number } | null {
  const held = heldGmailAttempt(db, draft, attemptId);
  if (!held) return null;
  const { attempt, binding } = held;
  if (attempt.state !== 'accepted') {
    const rfcMessageId = binding.rfcMessageId;
    if (typeof rfcMessageId !== 'string' || !rfcMessageId || rfcMessageId.length > 998 || attempt.dispatchedAt === null)
      return null;
    const sent = db
      .prepare(
        `SELECT m.message_id FROM gmail_messages AS m INDEXED BY gmail_messages_sent
         JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id
         WHERE m.account_id=? AND coalesce(m.timestamp,-8640000000000001) BETWEEN ? AND ?
           AND m.provider_sent=1 AND m.provider_draft=0 AND r.state='live'
           AND EXISTS (SELECT 1 FROM gmail_message_headers AS h
             WHERE h.record_id=m.record_id AND lower(h.name)='message-id' AND h.value=?)
         LIMIT 2`,
      )
      .all(
        draft.accountId,
        attempt.dispatchedAt - LOST_SEND_CLOCK_SKEW_MS,
        attempt.dispatchedAt + LOST_SEND_CLOCK_SKEW_MS,
        rfcMessageId,
      ) as { message_id: string }[];
    const nativeMessageId = sent.length === 1 ? sent[0]?.message_id : undefined;
    return nativeMessageId ? { nativeMessageId, observedAt: now } : null;
  }
  const nativeMessageId = acceptedReceiptId(db, attemptId);
  if (!nativeMessageId) return null;
  const matches = db
    .prepare(
      "SELECT m.record_id FROM gmail_messages AS m INDEXED BY gmail_messages_account_message JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id WHERE m.account_id=? AND m.message_id=? AND m.provider_sent=1 AND m.provider_draft=0 AND r.state='live' LIMIT 2",
    )
    .all(draft.accountId, nativeMessageId) as { record_id: string }[];
  return matches.length === 1 ? { nativeMessageId, observedAt: now } : null;
}
