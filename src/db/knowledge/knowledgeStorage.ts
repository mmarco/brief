import type { Db } from '../index';
import type { KnowledgeKey } from '../../shared/web/knowledge';

export interface AddedKnowledgeFile {
  id: string;
  name: string;
  bytes: number;
  mime: string | null;
  addedAt: number;
  digest: string;
  device: string;
  inode: string;
}

export interface AddedKnowledgeFileRow extends Omit<AddedKnowledgeFile, 'digest' | 'device' | 'inode'> {
  state: 'copying' | 'ready' | 'removing';
  digest: string | null;
  device: string | null;
  inode: string | null;
}

const row = (value: Record<string, unknown>): AddedKnowledgeFileRow => ({
  id: value.id as string,
  name: value.name as string,
  bytes: value.bytes as number,
  mime: value.mime as string | null,
  addedAt: value.added_at as number,
  digest: value.digest as string | null,
  device: value.device as string | null,
  inode: value.inode as string | null,
  state: value.state as AddedKnowledgeFileRow['state'],
});
const ready = (value: AddedKnowledgeFileRow): AddedKnowledgeFile => ({
  id: value.id,
  name: value.name,
  bytes: value.bytes,
  mime: value.mime,
  addedAt: value.addedAt,
  digest: value.digest!,
  device: value.device!,
  inode: value.inode!,
});

export function beginAddedKnowledgeFile(
  db: Db,
  input: { id: string; name: string; mime?: string | null },
  now = Date.now(),
): void {
  db.prepare(
    `INSERT INTO knowledge_added_files(id,name,mime,state,added_at,updated_at)
    VALUES(?,?,?,'copying',?,?)`,
  ).run(input.id, input.name, input.mime ?? null, now, now);
}

export function finishAddedKnowledgeFile(
  db: Db,
  id: string,
  facts: { bytes: number; digest: string; device: string; inode: string },
  now = Date.now(),
): boolean {
  return (
    db
      .prepare(
        `UPDATE knowledge_added_files SET state='ready',bytes=?,digest=?,device=?,inode=?,updated_at=?
    WHERE id=? AND state='copying'`,
      )
      .run(facts.bytes, facts.digest, facts.device, facts.inode, now, id).changes === 1
  );
}

export function getAddedKnowledgeFileRow(db: Db, id: string): AddedKnowledgeFileRow | null {
  const value = db.prepare('SELECT * FROM knowledge_added_files WHERE id=?').get(id) as
    Record<string, unknown> | undefined;
  return value ? row(value) : null;
}

export function getAddedKnowledgeFile(db: Db, id: string): AddedKnowledgeFile | null {
  const value = getAddedKnowledgeFileRow(db, id);
  return value?.state === 'ready' ? ready(value) : null;
}

export function listAddedKnowledgeFiles(db: Db): AddedKnowledgeFile[] {
  return (
    db.prepare(`SELECT * FROM knowledge_added_files WHERE state='ready' ORDER BY added_at DESC,id`).all() as Record<
      string,
      unknown
    >[]
  ).map((value) => ready(row(value)));
}

export function listUnfinishedAddedKnowledgeFiles(db: Db): AddedKnowledgeFileRow[] {
  return (
    db.prepare(`SELECT * FROM knowledge_added_files WHERE state<>'ready'`).all() as Record<string, unknown>[]
  ).map(row);
}

export function markAddedKnowledgeFileRemoving(db: Db, id: string, now = Date.now()): boolean {
  return (
    db
      .prepare(`UPDATE knowledge_added_files SET state='removing',updated_at=? WHERE id=? AND state='ready'`)
      .run(now, id).changes === 1
  );
}

export function removeAddedKnowledgeFileRow(db: Db, id: string): void {
  db.prepare('DELETE FROM knowledge_added_files WHERE id=?').run(id);
}

const starIdentity = (key: KnowledgeKey): [string, string, string] =>
  key.kind === 'added'
    ? ['added', key.id, '']
    : key.kind === 'attachment'
      ? ['attachment', key.recordId, key.attachmentId]
      : [key.kind, key.recordId, ''];

export function isKnowledgeStarred(db: Db, key: KnowledgeKey): boolean {
  const [kind, itemId, attachmentId] = starIdentity(key);
  return !!db
    .prepare('SELECT 1 FROM knowledge_stars WHERE kind=? AND item_id=? AND attachment_id=?')
    .get(kind, itemId, attachmentId);
}

export function knowledgeRevision(db: Db): number {
  return (db.prepare('SELECT revision FROM knowledge_revision WHERE id=1').get() as { revision: number }).revision;
}

export function setKnowledgeStar(db: Db, key: KnowledgeKey, starred: boolean, now = Date.now()): void {
  const [kind, itemId, attachmentId] = starIdentity(key);
  if (starred)
    db.prepare(
      `INSERT INTO knowledge_stars(kind,item_id,attachment_id,starred_at) VALUES(?,?,?,?)
    ON CONFLICT(kind,item_id,attachment_id) DO NOTHING`,
    ).run(kind, itemId, attachmentId, now);
  else
    db.prepare('DELETE FROM knowledge_stars WHERE kind=? AND item_id=? AND attachment_id=?').run(
      kind,
      itemId,
      attachmentId,
    );
}
