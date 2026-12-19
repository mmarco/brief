import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { readEmailDraft, requireEmailAccount } from './drafts';
import { heldEmailAttemptForDraft } from './attempts';
import { privateSnapshot, type PrivateProviderSnapshot } from './types';
import {
  validateProviderBinding,
  type ProviderDraftBinding,
  type RenderedEmail,
} from '../../shared/node/emailComposeProvider';

export type EmailOperation = {
  id: string;
  draftId: string;
  localRevision: number;
  kind: 'save' | 'discard';
  state: 'started' | 'settled' | 'unknown';
  candidate: ProviderDraftBinding | null;
  result: PrivateProviderSnapshot | null;
  prepared: PrivateProviderSnapshot['message'] | null;
};
type Row = {
  id: string;
  draft_id: string;
  local_revision: number;
  kind: EmailOperation['kind'];
  state: EmailOperation['state'];
  candidate_json: string | null;
  result_json: string | null;
  prepared_json: string | null;
};
const fromRow = (row: Row): EmailOperation => ({
  id: row.id,
  draftId: row.draft_id,
  localRevision: row.local_revision,
  kind: row.kind,
  state: row.state,
  candidate: row.candidate_json ? (JSON.parse(row.candidate_json) as ProviderDraftBinding) : null,
  result: row.result_json ? (JSON.parse(row.result_json) as PrivateProviderSnapshot) : null,
  prepared: row.prepared_json ? (JSON.parse(row.prepared_json) as PrivateProviderSnapshot['message']) : null,
});
export function heldEmailOperation(db: Db, draftId: string): EmailOperation | null {
  const row = db
    .prepare(
      "SELECT * FROM email_compose_operations WHERE draft_id=? AND state<>'settled' ORDER BY created_at DESC,id DESC LIMIT 1",
    )
    .get(draftId) as Row | undefined;
  return row ? fromRow(row) : null;
}
export function emailStageOperationForAttempt(
  db: Db,
  attempt: { draftId: string; localRevision: number; createdAt: number },
): EmailOperation | null {
  const row = db
    .prepare(
      `SELECT * FROM email_compose_operations WHERE draft_id=? AND local_revision=? AND kind='save'
    AND created_at>=? ORDER BY created_at DESC,id DESC LIMIT 1`,
    )
    .get(attempt.draftId, attempt.localRevision, attempt.createdAt) as Row | undefined;
  return row ? fromRow(row) : null;
}
export function beginEmailOperation(
  db: Db,
  draftId: string,
  localRevision: number,
  kind: EmailOperation['kind'],
  now: number,
  message?: PrivateProviderSnapshot['message'] | RenderedEmail,
): EmailOperation {
  return db.transaction(() => {
    const draft = readEmailDraft(db, draftId);
    if (!draft || draft.state !== 'active' || draft.revision < localRevision)
      throw new Error('email-compose-stale-draft');
    requireEmailAccount(db, draft);
    if (heldEmailOperation(db, draftId)) throw new Error('email-compose-operation-held');
    if (kind === 'discard' && heldEmailAttemptForDraft(db, draftId)) throw new Error('email-compose-send-held');
    const id = randomUUID();
    const prepared = message
      ? {
          ...message,
          files: message.files.map(({ id, name, mimeType, size, sha256 }) => ({ id, name, mimeType, size, sha256 })),
        }
      : null;
    db.prepare(
      "INSERT INTO email_compose_operations(id,draft_id,local_revision,kind,state,created_at,updated_at,prepared_json) VALUES(?,?,?,?,'started',?,?,?)",
    ).run(id, draftId, localRevision, kind, now, now, prepared ? JSON.stringify(prepared) : null);
    return { id, draftId, localRevision, kind, state: 'started' as const, candidate: null, result: null, prepared };
  })();
}
/** Evidence is safe to retain after a generation change; it never authorizes another provider effect. */
export function finishEmailOperation(
  db: Db,
  id: string,
  state: 'settled' | 'unknown',
  now: number,
  result?: PrivateProviderSnapshot,
  candidate?: ProviderDraftBinding,
): void {
  const row = db.prepare('SELECT * FROM email_compose_operations WHERE id=?').get(id) as Row | undefined;
  if (!row || row.state === 'settled') return;
  const draft = readEmailDraft(db, row.draft_id);
  if (!draft) return;
  for (const binding of [candidate, result?.binding]) {
    if (!binding) continue;
    const validation = validateProviderBinding(draft, binding);
    if (!validation.ok) throw new Error(validation.code);
  }
  db.prepare(
    'UPDATE email_compose_operations SET state=?,updated_at=?,result_json=COALESCE(?,result_json),candidate_json=COALESCE(?,candidate_json) WHERE id=?',
  ).run(
    state,
    now,
    result ? JSON.stringify(privateSnapshot(result)) : null,
    candidate ? JSON.stringify(candidate) : null,
    id,
  );
}
