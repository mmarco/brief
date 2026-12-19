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
import { privateSnapshot } from './types';
import { heldReplyParent } from './replyParent';

type DraftRow = {
  id: string;
  account_id: string;
  provider: PrivateEmailDraft['provider'];
  generation: number;
  kind: PrivateEmailDraft['kind'];
  parent_record_id: string | null;
  save_policy: PrivateEmailDraft['savePolicy'];
  origin_record_id: string | null;
  origin_binding_json: string | null;
  origin_snapshot_json: string | null;
  reply_parent_record_id: string | null;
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
  savePolicy: row.save_policy,
  originRecordId: row.origin_record_id,
  originBinding: row.origin_binding_json
    ? (JSON.parse(row.origin_binding_json) as PrivateEmailDraft['originBinding'])
    : null,
  originSnapshot: row.origin_snapshot_json
    ? (JSON.parse(row.origin_snapshot_json) as PrivateEmailDraft['originSnapshot'])
    : null,
  replyParentRecordId: row.reply_parent_record_id,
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
    savePolicy?: PrivateEmailDraft['savePolicy'];
    originRecordId?: string;
    originBinding?: NonNullable<PrivateEmailDraft['originBinding']>;
    now: number;
  },
): PrivateEmailDraft {
  return db.transaction(() => {
    requireEmailAccount(db, input);
    checkFields(input.fields);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO email_compose_drafts(id,account_id,provider,generation,kind,parent_record_id,save_policy,origin_record_id,origin_binding_json,revision,fields_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,1,?,?,?)`,
    ).run(
      id,
      input.accountId,
      input.provider,
      input.generation,
      input.kind,
      input.parentRecordId ?? null,
      input.savePolicy ?? 'provider',
      input.originRecordId ?? null,
      input.originBinding ? JSON.stringify(input.originBinding) : null,
      JSON.stringify(input.fields),
      input.now,
      input.now,
    );
    return readEmailDraft(db, id)!;
  })();
}
export function setEmailDraftOriginSnapshot(
  db: Db,
  id: string,
  snapshot: Parameters<typeof privateSnapshot>[0],
  replyParentRecordId: string | null = null,
): void {
  const draft = readEmailDraft(db, id);
  if (!draft || draft.savePolicy !== 'local' || draft.kind !== 'draft' || !draft.originRecordId)
    throw new Error('email-compose-origin-unavailable');
  requireEmailAccount(db, draft);
  if (
    snapshot.binding.provider !== draft.provider ||
    snapshot.binding.accountId !== draft.accountId ||
    snapshot.binding.generation !== draft.generation
  )
    throw new Error('email-compose-account-changed');
  if (
    replyParentRecordId &&
    heldReplyParent(db, draft.originRecordId, snapshot.message.inReplyTo) !== replyParentRecordId
  )
    throw new Error('email-compose-parent-changed');
  db.prepare(
    'UPDATE email_compose_drafts SET origin_binding_json=?,origin_snapshot_json=?,reply_parent_record_id=? WHERE id=?',
  ).run(JSON.stringify(snapshot.binding), JSON.stringify(privateSnapshot(snapshot)), replyParentRecordId, id);
}
export function findEmailDraftByOrigin(
  db: Db,
  accountId: string,
  generation: number,
  recordId: string,
): PrivateEmailDraft | null {
  const row = db
    .prepare(
      "SELECT id FROM email_compose_drafts WHERE account_id=? AND generation=? AND origin_record_id=? AND state='active' LIMIT 1",
    )
    .get(accountId, generation, recordId) as { id: string } | undefined;
  return row ? readEmailDraft(db, row.id) : null;
}
/** Exact Gmail draft identity survives edits that replace the provider message ID. */
export function findEmailDraftByGmailOriginDraftId(
  db: Db,
  accountId: string,
  generation: number,
  gmailDraftId: string,
): PrivateEmailDraft | null {
  if (!gmailDraftId) return null;
  const rows = db
    .prepare(
      `SELECT id FROM email_compose_drafts WHERE account_id=? AND generation=? AND provider='gmail'
      AND kind='draft' AND save_policy='local' AND state='active'
      AND json_extract(origin_binding_json,'$.draftId')=? LIMIT 2`,
    )
    .all(accountId, generation, gmailDraftId) as { id: string }[];
  if (rows.length > 1) throw new Error('email-compose-origin-ambiguous');
  return rows[0] ? readEmailDraft(db, rows[0].id) : null;
}
/** Move a local copy's link only after current readback proved the same Gmail draft. */
export function rekeyEmailDraftGmailOrigin(
  db: Db,
  id: string,
  recordId: string,
  binding: Extract<NonNullable<PrivateEmailDraft['originBinding']>, { provider: 'gmail' }>,
): PrivateEmailDraft {
  return db.transaction(() => {
    const draft = readEmailDraft(db, id);
    if (
      !draft ||
      draft.state !== 'active' ||
      draft.savePolicy !== 'local' ||
      draft.kind !== 'draft' ||
      draft.provider !== 'gmail' ||
      draft.originBinding?.provider !== 'gmail' ||
      draft.accountId !== binding.accountId ||
      draft.generation !== binding.generation ||
      draft.originBinding.draftId !== binding.draftId
    )
      throw new Error('email-compose-origin-changed');
    requireEmailAccount(db, draft);
    const match = findEmailDraftByGmailOriginDraftId(db, binding.accountId, binding.generation, binding.draftId);
    if (match?.id !== id) throw new Error('email-compose-origin-ambiguous');
    // Two live source rows can name the same current draft. Once updated to this provider message, keep the first.
    if (draft.originBinding.messageId === binding.messageId) return draft;
    db.prepare(
      'UPDATE email_compose_drafts SET origin_record_id=?,parent_record_id=?,origin_binding_json=? WHERE id=?',
    ).run(recordId, recordId, JSON.stringify(binding), id);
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
/**
 * A new message that the user never filled: opened from New message and left. It holds no recipient, subject, text or
 * file, and no provider copy. It is not a draft to list, and the next New message of the account opens it again, so a
 * visit to New message does not leave a row behind. `alias` is the table alias of `email_compose_drafts`.
 */
export const untouchedNewEmailDraftSql = (alias: string): string => {
  if (!/^[a-z_]+$/i.test(alias)) throw new Error('email-compose-invalid-alias');
  const blank = (field: string): string => `trim(coalesce(json_extract(${alias}.fields_json,'$.${field}'),''))=''`;
  return `(${alias}.kind='new' AND ${alias}.save_policy='local' AND ${alias}.provider_saved_revision IS NULL
    AND ${alias}.parent_record_id IS NULL AND ${alias}.origin_record_id IS NULL
    AND ${['to', 'cc', 'bcc', 'subject', 'markdown'].map(blank).join(' AND ')}
    AND NOT EXISTS (SELECT 1 FROM email_compose_files f WHERE f.draft_id=${alias}.id AND f.state<>'removed')
    AND NOT EXISTS (SELECT 1 FROM email_compose_attempts t WHERE t.draft_id=${alias}.id))`;
};
/** The newest untouched new message of the account's current generation, to open again. */
export function untouchedNewEmailDraft(db: Db, accountId: string, generation: number): PrivateEmailDraft | null {
  const row = db
    .prepare(
      `SELECT d.id FROM email_compose_drafts d WHERE d.account_id=? AND d.generation=? AND d.state='active'
       AND ${untouchedNewEmailDraftSql('d')} ORDER BY d.updated_at DESC,d.id DESC LIMIT 1`,
    )
    .get(accountId, generation) as { id: string } | undefined;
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
    AND NOT ${untouchedNewEmailDraftSql('d')}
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
