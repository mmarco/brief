import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import type { ProviderOutcome, RenderedEmail, ProviderDraftBinding } from '../../shared/node/emailComposeProvider';
import { readEmailDraft, requireEmailAccount } from './drafts';
import { readEmailRevision } from './revisions';
import { privateSnapshot, type EmailAttempt, type EmailAttemptState, type PrivateProviderSnapshot } from './types';

export const LOCAL_UNBOUND_REVISION = 'brief-local-unbound';
export const isUnboundLocalAttempt = (attempt: EmailAttempt): boolean =>
  attempt.snapshot.revision.token === LOCAL_UNBOUND_REVISION;
function localBinding(draft: ReturnType<typeof readEmailDraft>): ProviderDraftBinding {
  if (!draft) throw new Error('email-compose-draft-gone');
  const owner = { provider: draft.provider, accountId: draft.accountId, generation: draft.generation };
  if (draft.provider === 'gmail') return { ...owner, provider: 'gmail', draftId: '', messageId: '' };
  if (draft.provider === 'outlook-mail') return { ...owner, provider: 'outlook-mail', messageId: '' };
  return { ...owner, provider: 'apple-mail', storeEpoch: '', nativeAccountId: '', mailboxId: '', messageId: '' };
}

type AttemptRow = {
  id: string;
  account_id: string;
  draft_id: string;
  local_revision: number;
  snapshot_json: string;
  authorization_id: string;
  state: EmailAttemptState;
  created_at: number;
  updated_at: number;
  dispatched_at: number | null;
};
export function getEmailAttempt(db: Db, id: string): EmailAttempt | null {
  const row = db.prepare('SELECT * FROM email_compose_attempts WHERE id=?').get(id) as AttemptRow | undefined;
  return row
    ? {
        id: row.id,
        accountId: row.account_id,
        draftId: row.draft_id,
        localRevision: row.local_revision,
        snapshot: JSON.parse(row.snapshot_json) as PrivateProviderSnapshot,
        authorizationId: row.authorization_id,
        state: row.state,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        dispatchedAt: row.dispatched_at,
      }
    : null;
}
export function latestEmailAttemptForDraft(db: Db, draftId: string): EmailAttempt | null {
  const row = db
    .prepare('SELECT id FROM email_compose_attempts WHERE draft_id=? ORDER BY created_at DESC,id DESC LIMIT 1')
    .get(draftId) as { id: string } | undefined;
  return row ? getEmailAttempt(db, row.id) : null;
}
/** A held authorization or outcome forbids provider draft retirement. */
export function heldEmailAttemptForDraft(db: Db, draftId: string): EmailAttempt | null {
  const row = db
    .prepare(
      "SELECT id FROM email_compose_attempts WHERE draft_id=? AND state IN ('prepared','dispatching','accepted','unknown','sent-confirmed') ORDER BY created_at DESC,id DESC LIMIT 1",
    )
    .get(draftId) as { id: string } | undefined;
  return row ? getEmailAttempt(db, row.id) : null;
}
export function authorizeEmailAttempt(
  db: Db,
  draftId: string,
  expectedRevision: number,
  now: number,
  localMessage?: RenderedEmail,
): EmailAttempt {
  return db.transaction(() => {
    const draft = readEmailDraft(db, draftId);
    if (!draft || draft.state !== 'active' || draft.revision !== expectedRevision)
      throw new Error('email-compose-stale-draft');
    requireEmailAccount(db, draft);
    const revision = readEmailRevision(db, draftId, draft.providerRevisionId);
    if (
      draft.savePolicy === 'local'
        ? !localMessage
        : !revision ||
          revision.stage !== 'committed' ||
          draft.providerSavedRevision !== expectedRevision ||
          revision.localRevision !== expectedRevision
    )
      throw new Error('email-compose-not-provider-saved');
    const snapshot = localMessage
      ? privateSnapshot({
          binding: localBinding(draft),
          revision: {
            provider: draft.provider,
            token: LOCAL_UNBOUND_REVISION,
            semanticFingerprint: localMessage.semanticFingerprint,
          },
          message: localMessage,
        })
      : revision!.snapshot;
    if (
      db
        .prepare("SELECT 1 FROM email_compose_operations WHERE draft_id=? AND kind='discard' AND state<>'settled'")
        .get(draftId)
    )
      throw new Error('email-compose-operation-held');
    if (heldEmailAttemptForDraft(db, draftId)) throw new Error('email-compose-attempt-held');
    const id = randomUUID(),
      authorizationId = randomUUID();
    db.prepare(
      `INSERT INTO email_compose_attempts(id,account_id,draft_id,local_revision,snapshot_json,authorization_id,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'prepared',?,?)`,
    ).run(id, draft.accountId, draftId, expectedRevision, JSON.stringify(snapshot), authorizationId, now, now);
    for (const file of snapshot.message.files) {
      const owned = db
        .prepare(
          "SELECT 1 FROM email_compose_files WHERE id=? AND account_id=? AND draft_id=? AND state='ready' AND sha256=? AND size=?",
        )
        .get(file.id, draft.accountId, draftId, file.sha256, file.size);
      if (!owned) throw new Error('email-compose-file-unavailable');
      db.prepare('INSERT INTO email_compose_file_leases(attempt_id,file_id,account_id) VALUES(?,?,?)').run(
        id,
        file.id,
        draft.accountId,
      );
    }
    return getEmailAttempt(db, id)!;
  })();
}
export function consumeEmailAuthorization(db: Db, id: string, authorizationId: string, now: number): boolean {
  return db.transaction(() => {
    const attempt = getEmailAttempt(db, id);
    if (!attempt || attempt.state !== 'prepared' || attempt.authorizationId !== authorizationId) return false;
    const draft = readEmailDraft(db, attempt.draftId);
    if (
      !draft ||
      draft.state !== 'active' ||
      draft.revision !== attempt.localRevision ||
      (draft.savePolicy === 'provider' && draft.providerSavedRevision !== attempt.localRevision)
    )
      return false;
    try {
      requireEmailAccount(db, draft);
    } catch {
      return false;
    }
    if (draft.savePolicy === 'local') {
      if (!isUnboundLocalAttempt(attempt) || draft.generation !== attempt.snapshot.binding.generation) return false;
    } else {
      const revision = readEmailRevision(db, draft.id, draft.providerRevisionId);
      if (!revision || JSON.stringify(revision.snapshot) !== JSON.stringify(attempt.snapshot)) return false;
    }
    return (
      db
        .prepare(
          "UPDATE email_compose_attempts SET state='dispatching',dispatched_at=?,updated_at=? WHERE id=? AND state='prepared'",
        )
        .run(now, now, id).changes === 1
    );
  })();
}
export function bindLocalEmailAttempt(
  db: Db,
  id: string,
  snapshot: PrivateProviderSnapshot,
  now: number,
): EmailAttempt {
  return db.transaction(() => {
    const attempt = getEmailAttempt(db, id);
    if (!attempt || attempt.state !== 'dispatching' || !isUnboundLocalAttempt(attempt))
      throw new Error('email-compose-attempt-held');
    const draft = readEmailDraft(db, attempt.draftId);
    if (!draft || draft.savePolicy !== 'local' || draft.revision !== attempt.localRevision)
      throw new Error('email-compose-stale-draft');
    requireEmailAccount(db, draft);
    if (
      snapshot.binding.provider !== draft.provider ||
      snapshot.binding.accountId !== draft.accountId ||
      snapshot.binding.generation !== draft.generation
    )
      throw new Error('email-compose-account-changed');
    // The provider's readback proves the binding and revision. Keep the authorized message's private file IDs:
    // provider observations may use new unselected IDs, while only these exact files carry attempt leases.
    const bound = { ...snapshot, message: attempt.snapshot.message };
    db.prepare("UPDATE email_compose_attempts SET snapshot_json=?,updated_at=? WHERE id=? AND state='dispatching'").run(
      JSON.stringify(bound),
      now,
      id,
    );
    return getEmailAttempt(db, id)!;
  })();
}
export function cancelEmailAuthorization(db: Db, id: string, now: number): boolean {
  return db.transaction(() => {
    const changed =
      db
        .prepare("UPDATE email_compose_attempts SET state='cancelled',updated_at=? WHERE id=? AND state='prepared'")
        .run(now, id).changes === 1;
    if (changed) db.prepare('DELETE FROM email_compose_file_leases WHERE attempt_id=?').run(id);
    return changed;
  })();
}
/** The Not sent code of a Send request refused because Brief was quitting (REV-32, D4; WS-08 final I3). */
export const EMAIL_SEND_QUIT_REFUSAL = 'email-compose-quitting';
/**
 * Records a Send request main refused before authorizing it (a Send that arrived after the quit drain began) as a
 * Not sent attempt of that revision, so the draft shows it now and when it next opens. It authorizes nothing, leases
 * no file and never dispatches. Nothing is recorded for a stale revision, a draft that was never saved to its
 * provider, or one whose held attempt already owns its outcome. Returns the recorded attempt, or null.
 */
export function recordEmailSendRefusal(
  db: Db,
  draftId: string,
  expectedRevision: number,
  code: string,
  now: number,
): EmailAttempt | null {
  return db.transaction(() => {
    const draft = readEmailDraft(db, draftId);
    if (!draft || draft.state !== 'active' || draft.revision !== expectedRevision) return null;
    requireEmailAccount(db, draft);
    if (heldEmailAttemptForDraft(db, draftId)) return null;
    const revision = readEmailRevision(db, draftId, draft.providerRevisionId);
    if (!revision && draft.savePolicy !== 'local') return null;
    const snapshot =
      revision?.snapshot ??
      privateSnapshot({
        binding: localBinding(draft),
        revision: { provider: draft.provider, token: LOCAL_UNBOUND_REVISION, semanticFingerprint: '' },
        message: {
          from: '',
          to: [],
          cc: [],
          bcc: [],
          subject: draft.fields.subject,
          html: '',
          text: '',
          semanticFingerprint: '',
          files: [],
          thread: null,
        },
      });
    const id = randomUUID();
    db.prepare(
      `INSERT INTO email_compose_attempts(id,account_id,draft_id,local_revision,snapshot_json,authorization_id,state,outcome_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'not-sent',?,?,?)`,
    ).run(
      id,
      draft.accountId,
      draftId,
      expectedRevision,
      JSON.stringify(snapshot),
      randomUUID(),
      JSON.stringify({ kind: 'not-sent', code } satisfies ProviderOutcome),
      now,
      now,
    );
    return getEmailAttempt(db, id);
  })();
}
/** The Not sent code an attempt recorded, or null when it recorded none. */
export function emailAttemptNotSentCode(db: Db, id: string): string | null {
  const row = db.prepare("SELECT outcome_json FROM email_compose_attempts WHERE id=? AND state='not-sent'").get(id) as
    { outcome_json: string | null } | undefined;
  if (!row?.outcome_json) return null;
  const outcome = JSON.parse(row.outcome_json) as ProviderOutcome;
  return outcome.kind === 'not-sent' ? outcome.code : null;
}
/**
 * Records a provider outcome and returns the state change it made, or null when the attempt already settled (or an
 * accepted attempt got no confirmation). Exactly one call moves an attempt to `sent-confirmed`.
 */
export function recordEmailOutcome(
  db: Db,
  id: string,
  outcome: ProviderOutcome,
  now: number,
): { from: EmailAttemptState; to: ProviderOutcome['kind'] } | null {
  return db.transaction((): { from: EmailAttemptState; to: ProviderOutcome['kind'] } | null => {
    const attempt = getEmailAttempt(db, id);
    if (!attempt || !['dispatching', 'accepted', 'unknown'].includes(attempt.state)) return null;
    if (attempt.state === 'accepted' && outcome.kind !== 'sent-confirmed') return null;
    db.prepare('UPDATE email_compose_attempts SET state=?,outcome_json=?,updated_at=? WHERE id=?').run(
      outcome.kind,
      JSON.stringify(outcome),
      now,
      id,
    );
    if (outcome.kind === 'not-sent' || outcome.kind === 'sent-confirmed')
      db.prepare('DELETE FROM email_compose_file_leases WHERE attempt_id=?').run(id);
    return { from: attempt.state, to: outcome.kind };
  })();
}
