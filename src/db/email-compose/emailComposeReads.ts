import { page } from '../readerReads';
import { listEmailDrafts, readEmailDraft } from './drafts';
import { getEmailAttempt } from './attempts';
import { readEmailHistory } from './history';
import type { Db } from '../index';
import type { EmailThreadReplyDraft, EmailThreadReplyRef } from '../../shared/web/emailCompose';

function attemptStatus(db: Db, id: string) {
  const attempt = getEmailAttempt(db, id);
  return attempt
    ? {
        id: attempt.id,
        draftId: attempt.draftId,
        accountId: attempt.accountId,
        localRevision: attempt.localRevision,
        state: attempt.state,
        updatedAt: attempt.updatedAt,
      }
    : null;
}

/**
 * A thread's saved reply drafts, newest first, so a reader can resume one after a restart. Only active reply,
 * reply-all and forward drafts of the account's current generation count, and, as in findEmailPreparation, not one
 * whose send was confirmed. The read never selects fields or body.
 */
function threadReplyDrafts(db: Db, ref: EmailThreadReplyRef): EmailThreadReplyDraft[] {
  if (ref.recordIds.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT d.id,d.kind,d.parent_record_id,d.updated_at FROM email_compose_drafts d
    JOIN source_accounts a ON a.id=d.account_id AND a.source=d.provider
    JOIN source_connections c ON c.account_id=d.account_id AND c.generation=d.generation
    WHERE d.account_id=? AND d.state='active' AND d.provider=? AND c.phase<>'deleting'
    AND d.kind IN ('reply','reply-all','forward') AND d.parent_record_id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM email_compose_attempts t
      WHERE t.account_id=d.account_id AND t.draft_id=d.id AND t.state='sent-confirmed')
    ORDER BY d.updated_at DESC,d.id DESC`,
    )
    .all(ref.accountId, ref.source, JSON.stringify(ref.recordIds)) as {
    id: string;
    kind: EmailThreadReplyDraft['kind'];
    parent_record_id: string;
    updated_at: number;
  }[];
  return rows.map((row) => ({
    draftId: row.id,
    kind: row.kind,
    parentRecordId: row.parent_record_id,
    updatedAt: row.updated_at,
  }));
}

export const emailComposeReads = {
  emailComposeHistory: page(readEmailHistory),
  emailComposeDraft: page(readEmailDraft),
  emailComposeDrafts: page(listEmailDrafts),
  emailComposeAttempt: page(attemptStatus),
  threadReplyDrafts: page(threadReplyDrafts),
};
