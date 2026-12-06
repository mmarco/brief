/** Bounded, read-only NoteStore acquisition for the typed Apple Notes source. */
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import type { Database as Db } from 'better-sqlite3';
import { coreDataToMs } from '../../shared/node/time';
import { requireSource } from '../../source/contract';

export interface NativeAccount {
  rowId: number;
  key: string;
}
export interface SourceNoteRow {
  rowId: number;
  accountKey: string;
  noteKey: string;
  folderKey: string | null;
  folderName: string;
  folderParentKey: string | null;
  title: string | null;
  snippet: string;
  createdAt: number | null;
  modifiedAt: number | null;
  pinned: boolean;
  deleted: boolean;
  noteData: Buffer | null;
  cryptoIv: Buffer | null;
}
interface Entities {
  note: number;
  account: number;
  folder: number;
}

function columns(db: Db, table: string): Set<string> {
  return new Set((db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((r) => r.name));
}

/** Resolve Core Data entity IDs from the store itself; a changed/partial schema fails closed. */
export function probeSourceSchema(db: Db): Entities {
  const object = columns(db, 'ZICCLOUDSYNCINGOBJECT');
  const data = columns(db, 'ZICNOTEDATA');
  for (const col of [
    'Z_PK',
    'Z_ENT',
    'ZIDENTIFIER',
    'ZTITLE1',
    'ZTITLE2',
    'ZSNIPPET',
    'ZACCOUNT7',
    'ZACCOUNT8',
    'ZFOLDER',
    'ZPARENT',
    'ZNOTEDATA',
    'ZCREATIONDATE1',
    'ZMODIFICATIONDATE1',
    'ZISPINNED',
    'ZMARKEDFORDELETION',
  ])
    requireSource(object.has(col), 'unsupported-notestore-schema');
  for (const col of ['Z_PK', 'ZDATA', 'ZCRYPTOINITIALIZATIONVECTOR'])
    requireSource(data.has(col), 'unsupported-notestore-schema');
  const primary = columns(db, 'Z_PRIMARYKEY');
  requireSource(primary.has('Z_NAME') && primary.has('Z_ENT'), 'unsupported-notestore-schema');
  const rows = db
    .prepare("SELECT Z_NAME name,Z_ENT entity FROM Z_PRIMARYKEY WHERE Z_NAME IN ('ICNote','ICAccount','ICFolder')")
    .all() as Array<{ name: string; entity: number }>;
  const ids = new Map(rows.map((r) => [r.name, r.entity]));
  const note = ids.get('ICNote'),
    account = ids.get('ICAccount'),
    folder = ids.get('ICFolder');
  requireSource(
    Number.isInteger(note) && Number.isInteger(account) && Number.isInteger(folder),
    'unsupported-notestore-schema',
  );
  return { note: note!, account: account!, folder: folder! };
}

export function noteStoreBinding(path: string): { path: string; device: string; inode: string } {
  const canonical = realpathSync(path);
  const stat = statSync(canonical);
  requireSource(stat.isFile(), 'notestore-unavailable');
  accessSync(canonical, constants.R_OK);
  return { path: canonical, device: String(stat.dev), inode: String(stat.ino) };
}

/** What tells a scheduled check the store has not changed since a walk began: the database and WAL file facts, never opened (stop-unchanged-source-rewrites D3). */
export interface NoteStoreStamp {
  db: { size: number; mtimeMs: number; ino: string };
  wal: { size: number; mtimeMs: number; ino: string } | null;
}
export function noteStoreStamp(path: string): NoteStoreStamp {
  const facts = (p: string) => {
    const s = statSync(p);
    return { size: s.size, mtimeMs: s.mtimeMs, ino: String(s.ino) };
  };
  const canonical = realpathSync(path);
  return { db: facts(canonical), wal: existsSync(`${canonical}-wal`) ? facts(`${canonical}-wal`) : null };
}

/** Field-wise equality; a missing recorded stamp (a checkpoint older than the stamp) never equals. */
export function sameNoteStoreStamp(recorded: NoteStoreStamp | undefined, current: NoteStoreStamp): boolean {
  if (!recorded) return false;
  const same = (a: NoteStoreStamp['db'] | null, b: NoteStoreStamp['db'] | null): boolean =>
    a === null || b === null ? a === b : a.size === b.size && a.mtimeMs === b.mtimeMs && a.ino === b.ino;
  return same(recorded.db ?? null, current.db) && same(recorded.wal ?? null, current.wal);
}

export function listNativeAccounts(db: Db, entities = probeSourceSchema(db)): NativeAccount[] {
  const rows = db
    .prepare('SELECT Z_PK rowId,ZIDENTIFIER key FROM ZICCLOUDSYNCINGOBJECT WHERE Z_ENT=? ORDER BY Z_PK')
    .all(entities.account) as Array<{ rowId: number; key: string | null }>;
  const seen = new Set<string>();
  return rows.map((row) => {
    requireSource(typeof row.key === 'string' && row.key.length > 0 && !seen.has(row.key), 'ambiguous-note-account');
    seen.add(row.key);
    return { rowId: row.rowId, key: row.key };
  });
}

export function sourceHighWatermark(db: Db, entities = probeSourceSchema(db)): number {
  const row = db
    .prepare('SELECT coalesce(max(Z_PK),0) value FROM ZICCLOUDSYNCINGOBJECT WHERE Z_ENT=?')
    .get(entities.note) as { value: number };
  requireSource(Number.isSafeInteger(row.value) && row.value >= 0, 'invalid-note-watermark');
  return row.value;
}

/** A missing row never implies deletion; only returned ZMARKEDFORDELETION does. */
export function sourceNotePage(
  db: Db,
  account: NativeAccount,
  afterRowId: number,
  highWatermark: number,
  limit: number,
  entities = probeSourceSchema(db),
): SourceNoteRow[] {
  requireSource(
    Number.isSafeInteger(afterRowId) &&
      afterRowId >= 0 &&
      Number.isSafeInteger(highWatermark) &&
      highWatermark >= afterRowId,
    'invalid-note-cursor',
  );
  requireSource(Number.isInteger(limit) && limit > 0 && limit <= 200, 'invalid-note-page-limit');
  const rows = db
    .prepare(
      `SELECT n.Z_PK rowId,n.ZIDENTIFIER noteKey,n.ZTITLE1 title,n.ZSNIPPET snippet,
    n.ZCREATIONDATE1 created,n.ZMODIFICATIONDATE1 modified,n.ZISPINNED pinned,
    n.ZMARKEDFORDELETION deleted,n.ZACCOUNT7 accountRowId,
    a.ZIDENTIFIER accountKey,a.Z_ENT accountEntity,
    f.ZIDENTIFIER folderKey,f.ZTITLE2 folderName,f.ZACCOUNT8 folderAccountRowId,f.Z_ENT folderEntity,
    parent.ZIDENTIFIER folderParentKey,
    d.ZDATA noteData,d.ZCRYPTOINITIALIZATIONVECTOR cryptoIv
    FROM ZICCLOUDSYNCINGOBJECT n
    LEFT JOIN ZICCLOUDSYNCINGOBJECT a ON a.Z_PK=n.ZACCOUNT7
    LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON f.Z_PK=n.ZFOLDER
    LEFT JOIN ZICCLOUDSYNCINGOBJECT parent ON parent.Z_PK=f.ZPARENT
    LEFT JOIN ZICNOTEDATA d ON d.Z_PK=n.ZNOTEDATA
    WHERE n.Z_ENT=? AND n.ZACCOUNT7=? AND n.Z_PK>? AND n.Z_PK<=?
      AND NOT (n.ZFOLDER IS NULL AND n.ZTITLE1 IS NULL AND coalesce(n.ZSNIPPET,'')=''
        AND n.ZCREATIONDATE1 IS NULL AND n.ZMODIFICATIONDATE1 IS NULL
        AND d.ZDATA IS NULL AND d.ZCRYPTOINITIALIZATIONVECTOR IS NULL
        AND coalesce(n.ZMARKEDFORDELETION,0)=0)
    ORDER BY n.Z_PK LIMIT ?`,
    )
    .all(entities.note, account.rowId, afterRowId, highWatermark, limit) as Array<{
    rowId: number;
    noteKey: string | null;
    title: string | null;
    snippet: string | null;
    created: number | null;
    modified: number | null;
    pinned: number | null;
    deleted: number | null;
    accountRowId: number;
    accountKey: string | null;
    accountEntity: number | null;
    folderKey: string | null;
    folderName: string | null;
    folderAccountRowId: number | null;
    folderEntity: number | null;
    folderParentKey: string | null;
    noteData: Buffer | null;
    cryptoIv: Buffer | null;
  }>;
  return rows.map((r) => {
    requireSource(typeof r.noteKey === 'string' && r.noteKey.length > 0, 'missing-note-identifier');
    requireSource(
      r.accountRowId === account.rowId && r.accountKey === account.key && r.accountEntity === entities.account,
      'ambiguous-note-account',
    );
    if (r.deleted !== 1)
      requireSource(
        typeof r.folderKey === 'string' &&
          r.folderKey.length > 0 &&
          r.folderEntity === entities.folder &&
          r.folderAccountRowId === account.rowId,
        'ambiguous-note-folder',
      );
    const toMs = (value: number | null): number | null => (value === null ? null : coreDataToMs(value));
    return {
      rowId: r.rowId,
      accountKey: r.accountKey,
      noteKey: r.noteKey,
      folderKey: r.folderKey,
      folderName: r.folderName ?? '',
      folderParentKey: r.folderParentKey,
      title: r.title,
      snippet: r.snippet ?? '',
      createdAt: toMs(r.created),
      modifiedAt: toMs(r.modified),
      pinned: r.pinned === 1,
      deleted: r.deleted === 1,
      noteData: r.noteData,
      cryptoIv: r.cryptoIv,
    };
  });
}
