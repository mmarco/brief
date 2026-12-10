import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { readEmailDraft, requireEmailAccount } from './drafts';

export type EmailFile = {
  id: string;
  accountId: string;
  draftId: string;
  revision: number;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  storageKey: string;
  origin: 'local' | 'provider';
  selected: boolean;
  state: 'staging' | 'ready' | 'removed';
  createdAt: number;
};
type FileRow = {
  id: string;
  account_id: string;
  draft_id: string;
  revision: number;
  name: string;
  mime_type: string;
  size: number;
  sha256: string;
  storage_key: string;
  origin: EmailFile['origin'];
  selected: number;
  state: EmailFile['state'];
  created_at: number;
};
const fromRow = (row: FileRow): EmailFile => ({
  id: row.id,
  accountId: row.account_id,
  draftId: row.draft_id,
  revision: row.revision,
  name: row.name,
  mimeType: row.mime_type,
  size: row.size,
  sha256: row.sha256,
  storageKey: row.storage_key,
  origin: row.origin,
  selected: row.selected === 1,
  state: row.state,
  createdAt: row.created_at,
});
type FileOwner = { accountId: string; generation: number; draftId: string; revision?: number };
const MIME_TYPE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;
function requireFileOwner(db: Db, owner: FileOwner): void {
  const draft = readEmailDraft(db, owner.draftId);
  if (
    !draft ||
    draft.state !== 'active' ||
    draft.accountId !== owner.accountId ||
    draft.generation !== owner.generation ||
    (owner.revision !== undefined && owner.revision !== draft.revision)
  )
    throw new Error('email-compose-file-owner');
  requireEmailAccount(db, draft);
}
export function listReusableEmailFiles(
  db: Db,
  owner: FileOwner,
  key: { name: string; size: number; sha256: string },
): EmailFile[] {
  requireFileOwner(db, owner);
  return (
    db
      .prepare(
        "SELECT * FROM email_compose_files WHERE account_id=? AND draft_id=? AND state='ready' AND name=? AND size=? AND sha256=? ORDER BY selected DESC,created_at,id LIMIT 4",
      )
      .all(owner.accountId, owner.draftId, key.name, key.size, key.sha256) as FileRow[]
  ).map(fromRow);
}
export function selectEmailFiles(db: Db, owner: FileOwner, ids: readonly string[]): void {
  db.transaction(() => {
    requireFileOwner(db, owner);
    if (ids.length > 100 || new Set(ids).size !== ids.length) throw new Error('email-compose-file-limit');
    const rows = db
      .prepare(
        "SELECT * FROM email_compose_files WHERE account_id=? AND draft_id=? AND state='ready' AND id IN (SELECT value FROM json_each(?))",
      )
      .all(owner.accountId, owner.draftId, JSON.stringify(ids)) as FileRow[];
    if (rows.length !== ids.length) throw new Error('email-compose-file-owner');
    if (rows.reduce((sum, row) => sum + row.size, 0) > 25 * 1024 * 1024) throw new Error('email-compose-file-limit');
    db.prepare('UPDATE email_compose_files SET selected=0 WHERE draft_id=? AND account_id=?').run(
      owner.draftId,
      owner.accountId,
    );
    db.prepare(
      'UPDATE email_compose_files SET selected=1 WHERE draft_id=? AND account_id=? AND id IN (SELECT value FROM json_each(?))',
    ).run(owner.draftId, owner.accountId, JSON.stringify(ids));
  })();
}
export function listEmailFiles(db: Db, draftId: string): EmailFile[] {
  return (
    db
      .prepare(
        "SELECT * FROM email_compose_files WHERE draft_id=? AND state='ready' AND selected=1 ORDER BY created_at,id LIMIT 101",
      )
      .all(draftId) as FileRow[]
  ).map(fromRow);
}

/** Exact effect-owned metadata lookup; removed files require an extant attempt lease. */
export function emailFileForOperation(db: Db, draftId: string, fileId: string, attemptId?: string): EmailFile | null {
  const row = db
    .prepare(
      `SELECT f.* FROM email_compose_files f WHERE f.draft_id=? AND f.id=?
    AND ((? IS NULL AND f.state='ready') OR (? IS NOT NULL AND EXISTS(SELECT 1 FROM email_compose_file_leases l WHERE l.file_id=f.id AND l.attempt_id=?)))`,
    )
    .get(draftId, fileId, attemptId ?? null, attemptId ?? null, attemptId ?? null) as FileRow | undefined;
  return row ? fromRow(row) : null;
}

export function forgetReleasedEmailFile(db: Db, accountId: string, fileId: string): void {
  db.prepare(
    `DELETE FROM email_compose_files WHERE id=? AND account_id=? AND state='removed'
    AND NOT EXISTS(SELECT 1 FROM email_compose_file_leases l WHERE l.file_id=email_compose_files.id)`,
  ).run(fileId, accountId);
}
/** Roll back only IDs returned by this unselected staging batch, including after Keep disabled the account. */
export function removeUnselectedEmailBatch(db: Db, owner: FileOwner, ids: readonly string[]): void {
  if (!ids.length) return;
  db.transaction(() => {
    const draft = db
      .prepare('SELECT account_id AS accountId,generation FROM email_compose_drafts WHERE id=?')
      .get(owner.draftId) as { accountId: string; generation: number } | undefined;
    if (!draft || draft.accountId !== owner.accountId || draft.generation !== owner.generation)
      throw new Error('email-compose-file-owner');
    db.prepare(
      `UPDATE email_compose_files SET state='removed' WHERE account_id=? AND draft_id=?
      AND selected=0 AND state='ready' AND id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS(SELECT 1 FROM email_compose_file_leases l WHERE l.file_id=email_compose_files.id)`,
    ).run(owner.accountId, owner.draftId, JSON.stringify(ids));
  })();
}
export function addEmailFile(
  db: Db,
  input: Omit<EmailFile, 'id' | 'state' | 'createdAt' | 'origin' | 'selected'> & {
    generation: number;
    now: number;
    origin?: EmailFile['origin'];
    selected?: boolean;
    /** A provider's read-back of `revision`: the draft may hold a newer local revision (ComposeFileOwner). */
    observation?: true;
  },
): EmailFile {
  return db.transaction(() => {
    if (input.observation && (input.origin !== 'provider' || input.selected !== false))
      throw new Error('email-compose-file-owner');
    const draft = readEmailDraft(db, input.draftId);
    if (
      !draft ||
      draft.state !== 'active' ||
      (input.observation ? draft.revision < input.revision : draft.revision !== input.revision)
    )
      throw new Error('email-compose-stale-draft');
    if (draft.accountId !== input.accountId || draft.generation !== input.generation)
      throw new Error('email-compose-file-owner');
    requireEmailAccount(db, draft);
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(input.storageKey) ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      !Number.isSafeInteger(input.size) ||
      input.size < 0 ||
      input.size > 25 * 1024 * 1024 ||
      !input.name ||
      /[\x00-\x1f/\\]/.test(input.name) ||
      input.name.length > 255 ||
      input.mimeType.length > 255 ||
      !MIME_TYPE.test(input.mimeType)
    )
      throw new Error('email-compose-invalid-file');
    const existing = listEmailFiles(db, draft.id);
    if (
      input.selected !== false &&
      (existing.length >= 100 || existing.reduce((sum, file) => sum + file.size, input.size) > 25 * 1024 * 1024)
    )
      throw new Error('email-compose-file-limit');
    const file: EmailFile = {
      id: randomUUID(),
      accountId: input.accountId,
      draftId: draft.id,
      revision: input.revision,
      name: input.name,
      mimeType: input.mimeType,
      size: input.size,
      sha256: input.sha256,
      storageKey: input.storageKey,
      origin: input.origin ?? 'local',
      selected: input.selected ?? true,
      state: 'ready',
      createdAt: input.now,
    };
    db.prepare(
      `INSERT INTO email_compose_files(id,account_id,draft_id,revision,name,mime_type,size,sha256,storage_key,state,created_at,origin,selected)
      VALUES(?,?,?,?,?,?,?,?,?,'ready',?,?,?)`,
    ).run(
      file.id,
      file.accountId,
      file.draftId,
      file.revision,
      file.name,
      file.mimeType,
      file.size,
      file.sha256,
      file.storageKey,
      file.createdAt,
      file.origin,
      file.selected ? 1 : 0,
    );
    return file;
  })();
}
export function removeEmailFile(db: Db, draftId: string, fileId: string, accountId: string, generation: number): void {
  db.transaction(() => {
    const draft = readEmailDraft(db, draftId);
    if (!draft || draft.accountId !== accountId || draft.generation !== generation)
      throw new Error('email-compose-file-owner');
    requireEmailAccount(db, draft);
    const result = db
      .prepare("UPDATE email_compose_files SET state='removed' WHERE id=? AND draft_id=? AND account_id=?")
      .run(fileId, draftId, accountId);
    if (!result.changes) throw new Error('email-compose-file-owner');
    // A removed file remains until all unresolved attempts release their durable leases.
  })();
}
export function releasableEmailFiles(db: Db, accountId: string, limit = 50, draftId?: string): EmailFile[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('email-compose-invalid-limit');
  return (
    db
      .prepare(
        `SELECT f.* FROM email_compose_files f WHERE f.account_id=? AND f.state='removed'
    AND (? IS NULL OR f.draft_id=?) AND NOT EXISTS(SELECT 1 FROM email_compose_file_leases l WHERE l.file_id=f.id)
    ORDER BY f.created_at,f.id LIMIT ?`,
      )
      .all(accountId, draftId ?? null, draftId ?? null, limit) as FileRow[]
  ).map(fromRow);
}
export function releasableEmailFilesByIds(db: Db, owner: FileOwner, ids: readonly string[]): EmailFile[] {
  if (ids.length > 100 || new Set(ids).size !== ids.length) throw new Error('email-compose-file-limit');
  const draft = db
    .prepare('SELECT account_id AS accountId,generation FROM email_compose_drafts WHERE id=?')
    .get(owner.draftId) as { accountId: string; generation: number } | undefined;
  if (!draft || draft.accountId !== owner.accountId || draft.generation !== owner.generation)
    throw new Error('email-compose-file-owner');
  return (
    db
      .prepare(
        `SELECT f.* FROM email_compose_files f WHERE f.account_id=? AND f.draft_id=?
    AND f.state='removed' AND f.id IN (SELECT value FROM json_each(?))
    AND NOT EXISTS(SELECT 1 FROM email_compose_file_leases l WHERE l.file_id=f.id)`,
      )
      .all(owner.accountId, owner.draftId, JSON.stringify(ids)) as FileRow[]
  ).map(fromRow);
}
