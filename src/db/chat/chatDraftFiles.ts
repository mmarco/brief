import type { FileNodeId } from '../../shared/node/fileNodeId';
/** Local staging metadata. Original chooser paths live only in the main/worker request. */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { chatDraftRow, chatDraftFiles } from './chatDrafts';
import { requireChatAccount } from './chatLocalState';
import { getSourceConnection } from '../source/sourceAccounts';
import {
  getWhatsappPreparation,
  validateWhatsappPreparationTarget,
  writeWhatsappPreparation,
} from '../whatsapp/whatsappSendPreparationStore';
import { CHAT_DRAFT_FILE_LIMIT, type ChatDraftFile } from '../../shared/web/chat';
import { getImessagePreparation, writeImessagePreparation } from '../imessage/imessageSendPreparation';
import {
  sourceFileLeaf,
  sourceFileCandidates,
  sourceFileCollisionKey,
  sourceFileMinute,
} from '../../shared/node/sourceFileName';
export interface DraftFileRow {
  id: string;
  draft_id: string;
  account_id: string;
  filename: string;
  bytes: number | null;
  digest: string | null;
  relative_path: string;
  generation: number;
  state: ChatDraftFile['state'];
  error_code: string | null;
  expected_device: FileNodeId | null;
  expected_inode: FileNodeId | null;
}
export interface DraftFileJobRow {
  file_id: string;
  phase: 'queued' | 'writing' | 'verified' | 'published';
  temp_relative_path: string;
  digest: string | null;
  bytes: number | null;
  expected_device: FileNodeId | null;
  expected_inode: FileNodeId | null;
}
export interface DraftFileCleanupRow {
  id: string;
  account_id: string;
  relative_path: string;
  expected_device: FileNodeId | null;
  expected_inode: FileNodeId | null;
}
function advanceDraftFileRevision(db: Db, draftId: string, now: number): void {
  const draft = chatDraftRow(db, draftId);
  if (!draft) throw new Error('chat-draft-missing');
  const nextRevision = draft.revision + 1;
  const preparation = draft.source === 'whatsapp' ? getWhatsappPreparation(db, draftId, draft.revision) : null;
  const next = preparation && {
    ...preparation,
    recipientProofs: preparation.recipientProofs.map((proof) => ({ ...proof, draftRevision: nextRevision })),
  };
  if (next) validateWhatsappPreparationTarget(next, draft.conversation_id, draft.account_id, nextRevision);
  db.prepare('UPDATE chat_drafts SET revision=revision+1,updated_at=? WHERE id=?').run(now, draftId);
  if (next) writeWhatsappPreparation(db, draftId, nextRevision, next);
  if (draft.source === 'imessage') {
    const imessage = getImessagePreparation(db, draftId, draft.revision);
    if (imessage) writeImessagePreparation(db, draftId, { ...imessage, draftRevision: nextRevision });
  }
}
export function markDraftFileMissing(db: Db, id: string, generation: number): void {
  db.prepare(
    "UPDATE chat_draft_files SET state='missing',error_code='chat-file-missing' WHERE id=? AND generation=?",
  ).run(id, generation);
}
export function publishDraftFile(db: Db, row: DraftFileRow, job: DraftFileJobRow): void {
  db.prepare(
    "UPDATE chat_draft_files SET state='ready',bytes=?,digest=?,expected_device=?,expected_inode=?,error_code=NULL WHERE id=?",
  ).run(job.bytes, job.digest, job.expected_device, job.expected_inode, row.id);
  db.prepare("UPDATE chat_draft_file_jobs SET phase='published' WHERE file_id=?").run(row.id);
}
export function deleteDraftFileJob(db: Db, id: string): void {
  db.prepare('DELETE FROM chat_draft_file_jobs WHERE file_id=?').run(id);
}
export function markDraftFileWriting(db: Db, id: string, device: FileNodeId, inode: FileNodeId): void {
  db.prepare("UPDATE chat_draft_file_jobs SET phase='writing',expected_device=?,expected_inode=? WHERE file_id=?").run(
    device,
    inode,
    id,
  );
  db.prepare('UPDATE chat_draft_files SET expected_device=?,expected_inode=? WHERE id=?').run(device, inode, id);
}
export function markDraftFileVerified(db: Db, id: string, bytes: number, digest: string): void {
  db.prepare("UPDATE chat_draft_file_jobs SET phase='verified',bytes=?,digest=? WHERE file_id=?").run(
    bytes,
    digest,
    id,
  );
}
export function draftFileCleanupRows(db: Db, after: string, accountId?: string): DraftFileCleanupRow[] {
  return db
    .prepare(
      `SELECT * FROM chat_draft_file_cleanup WHERE id>? ${accountId ? 'AND account_id=?' : ''} ORDER BY id LIMIT 50`,
    )
    .all(after, ...(accountId ? [accountId] : [])) as DraftFileCleanupRow[];
}
export function readyDraftFileAtPath(db: Db, relativePath: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM chat_draft_files WHERE relative_path=? AND state='ready'
    UNION ALL SELECT 1 FROM whatsapp_send_file_leases WHERE relative_path=?
    UNION ALL SELECT 1 FROM imessage_send_file_leases WHERE relative_path=? LIMIT 1`,
    )
    .get(relativePath, relativePath, relativePath);
}
export function deleteDraftFileCleanup(db: Db, id: string): void {
  db.prepare('DELETE FROM chat_draft_file_cleanup WHERE id=?').run(id);
}
export function failDraftFileCleanup(db: Db, id: string): void {
  db.prepare(
    "UPDATE chat_draft_file_cleanup SET attempts=attempts+1,error_code='chat-file-cleanup-failed' WHERE id=?",
  ).run(id);
}
export function draftFileJobIds(db: Db, after: string): string[] {
  return db
    .prepare('SELECT file_id FROM chat_draft_file_jobs WHERE file_id>? ORDER BY file_id LIMIT 50')
    .pluck()
    .all(after) as string[];
}
export function hasDraftFileWork(db: Db, accountId?: string): boolean {
  if (accountId) return !!db.prepare('SELECT 1 FROM chat_draft_file_cleanup WHERE account_id=? LIMIT 1').get(accountId);
  return !!(
    db.prepare('SELECT 1 FROM chat_draft_file_jobs LIMIT 1').get() ||
    db.prepare('SELECT 1 FROM chat_draft_file_cleanup LIMIT 1').get()
  );
}
export function draftFileRow(db: Db, id: string): DraftFileRow | null {
  return (db.prepare('SELECT * FROM chat_draft_files WHERE id=?').get(id) as DraftFileRow | undefined) ?? null;
}
export function draftFileJob(db: Db, id: string): DraftFileJobRow | null {
  return (
    (db.prepare('SELECT * FROM chat_draft_file_jobs WHERE file_id=?').get(id) as DraftFileJobRow | undefined) ?? null
  );
}
export function requireDraftFile(db: Db, id: string): DraftFileRow {
  const row = draftFileRow(db, id);
  if (!row) throw new Error('chat-draft-file-missing');
  const draft = chatDraftRow(db, row.draft_id);
  if (!draft) throw new Error('chat-draft-missing');
  requireChatAccount(db, draft.source, row.account_id);
  return row;
}
export function currentDraftFile(db: Db, row: DraftFileRow): boolean {
  const current = draftFileRow(db, row.id),
    draft = chatDraftRow(db, row.draft_id);
  return (
    !!current &&
    !!draft &&
    current.generation === row.generation &&
    draft.generation === row.generation &&
    !['deleting', 'disconnecting'].includes(getSourceConnection(db, row.account_id).phase)
  );
}
export function stageDraftFileIntents(
  db: Db,
  draftId: string,
  files: Array<{ filename: string; bytes: number }>,
  now: number,
): DraftFileRow[] {
  return db
    .transaction(() => {
      const draft = chatDraftRow(db, draftId);
      if (!draft) throw new Error('chat-draft-missing');
      requireChatAccount(db, draft.source, draft.account_id);
      if (
        chatDraftFiles(db, draftId).length + files.length > CHAT_DRAFT_FILE_LIMIT ||
        files.some((f) => !Number.isSafeInteger(f.bytes) || f.bytes < 0)
      )
        throw new Error('chat-draft-file-limit');
      const rows: DraftFileRow[] = [];
      const prefix = `${draft.account_id}/${draftId}/`;
      const names = db
        .prepare(
          'SELECT relative_path FROM chat_draft_files WHERE draft_id=? UNION SELECT relative_path FROM chat_draft_file_cleanup WHERE relative_path>=? AND relative_path<?',
        )
        .pluck()
        .all(draftId, prefix, prefix.slice(0, -1) + '0') as string[];
      const reserved = new Set(
        names
          .filter((path) => path.startsWith(prefix))
          .map((path) => sourceFileCollisionKey(path.slice(prefix.length))),
      );
      for (const file of files) {
        const id = createHash('sha256').update(`${draftId}:${randomUUID()}`).digest('hex');
        const leaf = sourceFileLeaf({ filename: file.filename });
        const candidate = sourceFileCandidates(
          leaf,
          sourceFileMinute(null, now, Intl.DateTimeFormat().resolvedOptions().timeZone),
          id,
        ).find((name) => !reserved.has(sourceFileCollisionKey(name)));
        if (!candidate) throw new Error('file-name-conflict');
        reserved.add(sourceFileCollisionKey(candidate));
        const relative = `${draft.account_id}/${draftId}/${candidate}`,
          temp = `${draft.account_id}/${draftId}/.brief-transfer-${id}`;
        db.prepare(
          "INSERT INTO chat_draft_files(id,draft_id,account_id,filename,bytes,relative_path,generation,state) VALUES(?,?,?,?,?,?,?,'pending')",
        ).run(id, draftId, draft.account_id, candidate, file.bytes, relative, draft.generation);
        db.prepare("INSERT INTO chat_draft_file_jobs(file_id,phase,temp_relative_path) VALUES(?,'queued',?)").run(
          id,
          temp,
        );
        rows.push(draftFileRow(db, id)!);
      }
      if (files.length) advanceDraftFileRevision(db, draftId, now);
      return rows;
    })
    .immediate();
}
export function removeDraftFile(db: Db, id: string, now: number): string {
  return db
    .transaction(() => {
      const row = requireDraftFile(db, id);
      db.prepare('DELETE FROM chat_draft_files WHERE id=?').run(id);
      advanceDraftFileRevision(db, row.draft_id, now);
      return row.account_id;
    })
    .immediate();
}
export function queueDraftFileCleanup(
  db: Db,
  row: DraftFileRow,
  relative: string,
  device: FileNodeId | null,
  inode: FileNodeId | null,
): void {
  db.prepare(
    'INSERT OR IGNORE INTO chat_draft_file_cleanup(id,account_id,relative_path,expected_device,expected_inode) VALUES(?,?,?,?,?)',
  ).run(randomUUID(), row.account_id, relative, device, inode);
}
export function failDraftFile(db: Db, row: DraftFileRow, error = 'chat-file-copy-failed'): void {
  db.transaction(() => {
    const job = draftFileJob(db, row.id);
    if (job) queueDraftFileCleanup(db, row, job.temp_relative_path, job.expected_device, job.expected_inode);
    queueDraftFileCleanup(db, row, row.relative_path, row.expected_device, row.expected_inode);
    db.prepare("UPDATE chat_draft_files SET state='failed',error_code=? WHERE id=? AND generation=?").run(
      error,
      row.id,
      row.generation,
    );
    db.prepare('DELETE FROM chat_draft_file_jobs WHERE file_id=?').run(row.id);
  }).immediate();
}
