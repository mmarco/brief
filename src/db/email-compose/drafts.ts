import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { getSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { retentionOperations } from '../source/sourceRetentionOperations';
import { decodeCursor, encodeCursor } from '../_cursor';
import {
  EMAIL_BODY_MAX_CHARACTERS,
  EMAIL_HEADER_MAX_CHARACTERS,
  type ComposeFields,
} from '../../shared/web/emailCompose';
import type { PrivateEmailDraft } from './types';

type DraftRow = {
  id: string;
  account_id: string;
  provider: PrivateEmailDraft['provider'];
  generation: number;
  kind: PrivateEmailDraft['kind'];
  parent_record_id: string | null;
  revision: number;
  fields_json: string;
  state: PrivateEmailDraft['state'];
  provider_saved_revision: number | null;
  provider_revision_id: string | null;
  created_at: number;
  updated_at: number;
};
const fromRow = (row: DraftRow): PrivateEmailDraft => ({
  id: row.id,
  accountId: row.account_id,
  provider: row.provider,
  generation: row.generation,
  kind: row.kind,
  parentRecordId: row.parent_record_id,
  revision: row.revision,
  fields: JSON.parse(row.fields_json) as ComposeFields,
  state: row.state,
  providerSavedRevision: row.provider_saved_revision,
  providerRevisionId: row.provider_revision_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
export function requireEmailAccount(
  db: Db,
  draft: Pick<PrivateEmailDraft, 'accountId' | 'generation' | 'provider'>,
): void {
  try {
    const account = getSourceAccount(db, draft.accountId),
      connection = getSourceConnection(db, draft.accountId);
    if (
      account.source === draft.provider &&
      connection.enabled === 1 &&
      connection.phase === 'idle' &&
      connection.generation === draft.generation
    )
      return;
  } catch {
    /* One stable boundary error, including deleted accounts. */
  }
  throw new Error('email-compose-account-changed');
}
function checkFields(fields: ComposeFields): void {
  for (const key of ['to', 'cc', 'bcc', 'subject', 'markdown'] as const) {
    if (
      typeof fields[key] !== 'string' ||
      fields[key].length > (key === 'markdown' ? EMAIL_BODY_MAX_CHARACTERS : EMAIL_HEADER_MAX_CHARACTERS)
    ) {
      throw new Error('email-compose-invalid-fields');
    }
  }
  if (/[\r\n]/.test(fields.subject)) throw new Error('email-compose-invalid-fields');
}
export function readEmailDraft(db: Db, id: string): PrivateEmailDraft | null {
  const row = db
    .prepare(
      `SELECT d.* FROM email_compose_drafts d JOIN source_connections c ON c.account_id=d.account_id
    WHERE d.id=? AND c.phase<>'deleting'`,
    )
    .get(id) as DraftRow | undefined;
  return row ? fromRow(row) : null;
}
export function createEmailDraft(
  db: Db,
  input: Pick<PrivateEmailDraft, 'accountId' | 'provider' | 'generation' | 'kind' | 'fields'> & {
    parentRecordId?: string;
    now: number;
  },
): PrivateEmailDraft {
  return db.transaction(() => {
    requireEmailAccount(db, input);
    checkFields(input.fields);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO email_compose_drafts(id,account_id,provider,generation,kind,parent_record_id,revision,fields_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,1,?,?,?)`,
    ).run(
      id,
      input.accountId,
      input.provider,
      input.generation,
      input.kind,
      input.parentRecordId ?? null,
      JSON.stringify(input.fields),
      input.now,
      input.now,
    );
    return readEmailDraft(db, id)!;
  })();
}
export function saveEmailDraft(
  db: Db,
  id: string,
  expectedRevision: number,
  fields: ComposeFields,
  now: number,
  nextRevision = expectedRevision + 1,
): { kind: 'saved' | 'stale'; draft: PrivateEmailDraft } {
  return db.transaction(() => {
    const draft = readEmailDraft(db, id);
    if (!draft || draft.state !== 'active') throw new Error('email-compose-draft-gone');
    requireEmailAccount(db, draft);
    checkFields(fields);
    if (draft.revision !== expectedRevision) return { kind: 'stale' as const, draft };
    if (!Number.isSafeInteger(nextRevision) || nextRevision <= expectedRevision)
      throw new Error('email-compose-invalid-revision');
    db.prepare('UPDATE email_compose_drafts SET revision=?,fields_json=?,updated_at=? WHERE id=? AND revision=?').run(
      nextRevision,
      JSON.stringify(fields),
      now,
      id,
      expectedRevision,
    );
    db.prepare(
      "UPDATE email_compose_attempts SET state='cancelled',updated_at=? WHERE draft_id=? AND state='prepared'",
    ).run(now, id);
    db.prepare(
      "DELETE FROM email_compose_file_leases WHERE attempt_id IN (SELECT id FROM email_compose_attempts WHERE draft_id=? AND state='cancelled')",
    ).run(id);
    return { kind: 'saved' as const, draft: readEmailDraft(db, id)! };
  })();
}

/** Preserve a pending local edit after Keep disabled exactly this account generation. No provider revision advances. */
export function saveEmailDraftAfterKeepFence(
  db: Db,
  owner: Pick<PrivateEmailDraft, 'id' | 'accountId' | 'provider' | 'generation'>,
  expectedRevision: number,
  fields: ComposeFields,
  now: number,
  nextRevision = expectedRevision + 1,
): { kind: 'saved' | 'stale'; draft: PrivateEmailDraft } {
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM email_compose_drafts WHERE id=?').get(owner.id) as DraftRow | undefined;
    if (
      !row ||
      row.state !== 'active' ||
      row.account_id !== owner.accountId ||
      row.provider !== owner.provider ||
      row.generation !== owner.generation
    )
      throw new Error('email-compose-account-changed');
    const account = getSourceAccount(db, owner.accountId);
    const connection = getSourceConnection(db, owner.accountId);
    if (
      account.source !== owner.provider ||
      connection.enabled !== 0 ||
      connection.generation !== owner.generation + 1 ||
      !retentionOperations(db).some(
        (operation) =>
          operation.source === owner.provider &&
          operation.mode === 'keep' &&
          operation.stage !== 'complete' &&
          (operation.allAccounts || operation.accountIds.includes(owner.accountId)),
      )
    )
      throw new Error('email-compose-account-changed');
    checkFields(fields);
    if (row.revision !== expectedRevision) return { kind: 'stale' as const, draft: fromRow(row) };
    if (!Number.isSafeInteger(nextRevision) || nextRevision <= expectedRevision)
      throw new Error('email-compose-invalid-revision');
    db.prepare('UPDATE email_compose_drafts SET revision=?,fields_json=?,updated_at=? WHERE id=? AND revision=?').run(
      nextRevision,
      JSON.stringify(fields),
      now,
      owner.id,
      expectedRevision,
    );
    db.prepare(
      "UPDATE email_compose_attempts SET state='cancelled',updated_at=? WHERE draft_id=? AND state='prepared'",
    ).run(now, owner.id);
    db.prepare(
      "DELETE FROM email_compose_file_leases WHERE attempt_id IN (SELECT id FROM email_compose_attempts WHERE draft_id=? AND state='cancelled')",
    ).run(owner.id);
    const saved = db.prepare('SELECT * FROM email_compose_drafts WHERE id=?').get(owner.id) as DraftRow;
    return { kind: 'saved' as const, draft: fromRow(saved) };
  })();
}

export function discardPrivateEmailDraft(db: Db, id: string, now: number): void {
  db.transaction(() => {
    const draft = readEmailDraft(db, id);
    if (!draft) throw new Error('email-compose-draft-gone');
    requireEmailAccount(db, draft);
    db.prepare(
      "UPDATE email_compose_attempts SET state='cancelled',updated_at=? WHERE draft_id=? AND state='prepared'",
    ).run(now, id);
    db.prepare(
      "DELETE FROM email_compose_file_leases WHERE attempt_id IN (SELECT id FROM email_compose_attempts WHERE draft_id=? AND state='cancelled')",
    ).run(id);
    db.prepare("UPDATE email_compose_files SET state='removed' WHERE draft_id=?").run(id);
    db.prepare("UPDATE email_compose_drafts SET state='discarded',updated_at=? WHERE id=?").run(now, id);
  })();
}

export function findEmailPreparation(
  db: Db,
  accountId: string,
  kind: PrivateEmailDraft['kind'],
  parentRecordId: string,
): PrivateEmailDraft | null {
  const row = db
    .prepare(
      `SELECT * FROM email_compose_drafts AS draft
       WHERE account_id=? AND kind=? AND parent_record_id=? AND state='active'
         AND NOT EXISTS (
           SELECT 1 FROM email_compose_attempts AS attempt
           WHERE attempt.draft_id=draft.id AND attempt.state='sent-confirmed'
         )
       ORDER BY updated_at DESC,id DESC LIMIT 1`,
    )
    .get(accountId, kind, parentRecordId) as DraftRow | undefined;
  return row ? readEmailDraft(db, row.id) : null;
}
export type EmailDraftScope = { accountId?: string; provider?: PrivateEmailDraft['provider'] };
export function listEmailDrafts(
  db: Db,
  scope: EmailDraftScope,
  cursor?: string,
  limit = 25,
): { items: PrivateEmailDraft[]; nextCursor: string | null } {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('email-compose-invalid-limit');
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([scope.accountId ?? null, scope.provider ?? null]))
    .digest('hex');
  let timestamp: number | null = null,
    id = '';
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (!decoded.id.startsWith(`${fingerprint}:`)) throw new Error('email-compose-cursor-scope');
    timestamp = decoded.timestamp;
    id = decoded.id.slice(fingerprint.length + 1);
  }
  const rows = db
    .prepare(
      `SELECT d.* FROM email_compose_drafts d JOIN source_connections c ON c.account_id=d.account_id
    WHERE d.state='active' AND c.phase<>'deleting' AND (? IS NULL OR d.account_id=?) AND (? IS NULL OR d.provider=?)
    AND (? IS NULL OR d.updated_at<? OR (d.updated_at=? AND d.id<?)) ORDER BY d.updated_at DESC,d.id DESC LIMIT ?`,
    )
    .all(
      scope.accountId ?? null,
      scope.accountId ?? null,
      scope.provider ?? null,
      scope.provider ?? null,
      timestamp,
      timestamp,
      timestamp,
      id,
      limit + 1,
    ) as DraftRow[];
  const items = rows.slice(0, limit).map(fromRow),
    last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.updatedAt, `${fingerprint}:${last.id}`) : null,
  };
}
