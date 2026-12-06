import type { Db } from '../index';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';
import { getEmailAttempt } from './attempts';
import { readEmailDraft, requireEmailAccount } from './drafts';
import type { PrivateEmailDraft } from './types';
import type { RenderedEmail } from '../../shared/node/emailComposeProvider';

/** Construct only after reading and verifying the exact acquired Sent EMLX/MIME. */
export interface VerifiedAppleSentContent {
  readonly recordId: string;
  readonly sourceSha256: string;
  readonly message: RenderedEmail;
}

function bareRfcMessageId(value: string): string | null {
  const bare = value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1) : value;
  return value.length <= 255 && /^[^\s<>@]+@[^\s<>@]+$/u.test(bare) ? bare : null;
}

type ComparableMessage = Omit<RenderedEmail, 'files'> & {
  readonly files: readonly Pick<RenderedEmail['files'][number], 'name' | 'mimeType' | 'size' | 'sha256'>[];
};

function sameMessage(a: ComparableMessage, b: ComparableMessage): boolean {
  const fields = (m: ComparableMessage) => ({
    from: m.from.toLowerCase(),
    to: m.to.map((x) => x.toLowerCase()),
    cc: m.cc.map((x) => x.toLowerCase()),
    bcc: m.bcc.map((x) => x.toLowerCase()),
    subject: m.subject,
    html: m.html,
    text: m.text,
    semanticFingerprint: m.semanticFingerprint,
    files: m.files.map(({ name, mimeType, size, sha256 }) => ({ name, mimeType, size, sha256 })),
  });
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b));
}

export function acquiredAppleSentEvidence(
  db: Db,
  draft: PrivateEmailDraft,
  attemptId: string,
  now: number,
  content: VerifiedAppleSentContent | null,
): { nativeMessageId: string; observedAt: number } | null {
  const current = readEmailDraft(db, draft.id);
  const attempt = getEmailAttempt(db, attemptId);
  if (
    !current ||
    current.provider !== 'apple-mail' ||
    current.accountId !== draft.accountId ||
    current.generation !== draft.generation ||
    !attempt ||
    attempt.draftId !== draft.id ||
    attempt.accountId !== draft.accountId ||
    attempt.state !== 'accepted' ||
    attempt.snapshot.binding.provider !== 'apple-mail' ||
    attempt.snapshot.binding.accountId !== draft.accountId ||
    attempt.snapshot.binding.generation !== draft.generation ||
    !content ||
    !/^[a-f0-9]{64}$/u.test(content.sourceSha256) ||
    !sameMessage(content.message, attempt.snapshot.message)
  )
    return null;
  try {
    requireEmailAccount(db, current);
  } catch {
    return null;
  }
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
  const receipt = accepted.evidence?.nativeMessageId;
  if (accepted.kind !== 'accepted' || typeof receipt !== 'string') return null;
  const bare = bareRfcMessageId(receipt);
  if (!bare) return null;
  const sentKeys = appleMailRoleMailboxKeys(db, 'sent', [draft.accountId]);
  if (!sentKeys.length) return null;
  const matches = db
    .prepare(
      "SELECT m.record_id FROM apple_mail_messages AS m JOIN source_records AS r ON r.id=m.record_id AND r.account_id=m.account_id WHERE m.account_id=? AND m.rfc_message_id IN (?,?) AND m.mailbox_key IN (SELECT value FROM json_each(?)) AND r.state='live' LIMIT 2",
    )
    .all(draft.accountId, bare, `<${bare}>`, JSON.stringify(sentKeys)) as { record_id: string }[];
  return matches.length === 1 && matches[0]?.record_id === content.recordId
    ? { nativeMessageId: receipt, observedAt: now }
    : null;
}
