/** Obsidian authoritative rows (add-obsidian-source). The vault is never opened here. */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { setAccountKind } from '../accountMode';
export function obsidianNotePath(db: Db, recordId: string): { path: string; removed_at: number | null } | undefined {
  return db.prepare('SELECT path,removed_at FROM obsidian_notes WHERE record_id=?').get(recordId) as
    { path: string; removed_at: number | null } | undefined;
}
export function obsidianFileInode(db: Db, accountId: string, path: string): string | undefined {
  return db
    .prepare("SELECT inode FROM obsidian_files WHERE account_id=? AND path=? AND kind='note'")
    .pluck()
    .get(accountId, path) as string | undefined;
}
export function obsidianHasStaleNoteContext(db: Db, accountId: string, context: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id
      WHERE n.account_id=? AND r.state='live' AND n.context<>? LIMIT 1`,
    )
    .get(accountId, context);
}
export function obsidianLiveNoteCount(db: Db, accountId: string): number {
  return (
    db
      .prepare(
        "SELECT count(*) n FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id WHERE n.account_id=? AND r.state='live' AND n.removed_at IS NULL",
      )
      .get(accountId) as { n: number }
  ).n;
}
export function setObsidianVaultContext(db: Db, accountId: string, context: string): void {
  db.transaction(() => {
    const result = db.prepare('UPDATE obsidian_vaults SET context=? WHERE account_id=?').run(context, accountId);
    if (result.changes !== 1) throw new Error('obsidian-vault-unbound');
    if (context !== 'ambiguous' && context !== 'work' && context !== 'personal')
      throw new Error('invalid-vault-context');
    setAccountKind(db, accountId, context === 'ambiguous' ? 'both' : context);
  })();
}
export function obsidianVaultCounts(db: Db, accountId: string): { notes: number; files: number } {
  return db
    .prepare(
      `SELECT (SELECT count(*) FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id WHERE n.account_id=? AND r.state='live' AND n.removed_at IS NULL) notes,
      (SELECT count(*) FROM obsidian_files WHERE account_id=?) files`,
    )
    .get(accountId, accountId) as { notes: number; files: number };
}
export function obsidianNotesToRelabel(
  db: Db,
  accountId: string,
  context: Payload['context'],
  after: string,
  limit: number,
): SourceRecord[] {
  return db
    .prepare(
      `SELECT r.* FROM source_records r JOIN obsidian_notes n ON n.record_id=r.id
          WHERE r.account_id=? AND r.state='live' AND n.context<>? AND r.id>? ORDER BY r.id LIMIT ?`,
    )
    .all(accountId, context, after, limit) as SourceRecord[];
}
import { stmt } from '../statements';
import {
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import { getSourceAccount } from '../source/sourceAccounts';
import { isSourceIdentitySuppressed } from '../source/sourceLifecycle';
import { vaultPathAlias } from '../../source/sourceDeletion';
import type { SourceRecord } from '../source/sourceRecords';
import {
  requireSource,
  type ObsidianLink,
  type ObsidianProperty,
  type ObsidianTag,
  type SnapshotScope,
  type SourcePayloads,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
import { obsidianLinkKey, obsidianNameKey, obsidianNoteKey } from '../../shared/web/obsidianMarkdown';

type Payload = SourcePayloads['obsidian'];
interface NoteRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  native_key: string;
  path: string;
  folder: string;
  title: string;
  name_key: string;
  created_at: number | null;
  modified_at: number | null;
  note_date: string;
  date_source: Payload['dateSource'];
  timestamp: number;
  context: Payload['context'];
  properties_json: string;
  properties_state: Payload['propertiesState'];
  body: string;
  body_format: 'markdown';
  body_status: Payload['bodyStatus'];
  preview: string | null;
  provider_revision: string | null;
  removed_at: number | null;
  removed_reason: Payload['removedReason'];
}
interface TagRow {
  tag: string;
  origin: ObsidianTag['origin'];
}
interface LinkRow {
  ordinal: number;
  target: string;
  target_key: string;
  subpath: string | null;
  display: string | null;
  embed: number;
  origin: ObsidianLink['origin'];
}

function validateScope(scope: SnapshotScope): void {
  requireSource(scope.kind === 'account', 'unsupported-obsidian-scope');
}

function writeTags(db: Db, recordId: string, tags: readonly ObsidianTag[]): void {
  stmt(db, 'DELETE FROM obsidian_note_tags WHERE record_id=?').run(recordId);
  const insert = stmt(db, 'INSERT INTO obsidian_note_tags(record_id,ordinal,tag,tag_key,origin) VALUES(?,?,?,?,?)');
  tags.forEach((t, ordinal) => insert.run(recordId, ordinal, t.tag, obsidianNameKey(t.tag), t.origin));
}

/**
 * Links are replaced from the payload. A link whose ordinal and target are
 * unchanged keeps its resolution, which the resolution pass owns (D97):
 * resolution never depends on where the linking note is, so a move or a
 * relabel republishing the note leaves it right. Any other row starts
 * unresolved until the pass runs in the same check.
 */
function writeLinks(db: Db, record: SourceRecord, links: readonly ObsidianLink[]): void {
  const kept = new Map(
    (
      stmt(db, 'SELECT ordinal,target,resolution,target_path FROM obsidian_note_links WHERE record_id=?').all(
        record.id,
      ) as Array<{ ordinal: number; target: string; resolution: string; target_path: string | null }>
    ).map((r) => [r.ordinal, r]),
  );
  stmt(db, 'DELETE FROM obsidian_note_links WHERE record_id=?').run(record.id);
  const insert = stmt(
    db,
    `INSERT INTO obsidian_note_links(record_id,ordinal,account_id,target,target_key,subpath,display,embed,origin,resolution,target_path,embed_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  links.forEach((l, ordinal) => {
    const old = kept.get(ordinal);
    const same = old !== undefined && old.target === l.target;
    insert.run(
      record.id,
      ordinal,
      record.account_id,
      l.target,
      obsidianLinkKey(l.target),
      l.subpath,
      l.display,
      Number(l.embed),
      l.origin,
      same ? old.resolution : 'unresolved',
      same ? old.target_path : null,
      l.embed ? obsidianEmbedId(record.id, ordinal) : null,
    );
  });
}

/** An embed's stable id: 64 hex characters, as media and Reveal ids are (D104). */
export function obsidianEmbedId(recordId: string, ordinal: number): string {
  return createHash('sha256').update(`obsidian-embed\0${recordId}\0${ordinal}`).digest('hex');
}

export const obsidianRepository: SourceRepository = {
  source: 'obsidian',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'obsidian-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'obsidian', 'source-mismatch');
    requireSource(getSourceAccount(db, record.account_id).account_key === p.accountKey, 'obsidian-account-conflict');
    const row: NoteRow = {
      record_id: record.id,
      account_id: record.account_id,
      native_key: p.nativeKey,
      path: p.path,
      folder: p.folder,
      title: p.title ?? '',
      name_key: obsidianNoteKey(p.path.slice(p.path.lastIndexOf('/') + 1)),
      created_at: p.createdAt,
      modified_at: p.modifiedAt,
      note_date: p.noteDate,
      date_source: p.dateSource,
      timestamp: p.timestamp ?? 0,
      context: p.context,
      properties_json: JSON.stringify(p.properties),
      properties_state: p.propertiesState,
      body: p.body,
      body_format: 'markdown',
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      provider_revision: p.providerRevision ?? null,
      removed_at: p.removedAt,
      removed_reason: p.removedReason,
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'obsidian_notes', row);
    writeTags(db, record.id, p.tags);
    writeLinks(db, record, p.links);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM obsidian_notes WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as NoteRow | undefined;
    if (!r) return;
    const tags = stmt(db, 'SELECT tag,origin FROM obsidian_note_tags WHERE record_id=? ORDER BY ordinal').all(
      record.id,
    ) as TagRow[];
    const links = stmt(db, 'SELECT * FROM obsidian_note_links WHERE record_id=? ORDER BY ordinal').all(
      record.id,
    ) as LinkRow[];
    const payload: Payload = {
      source: 'obsidian',
      nativeKey: r.native_key,
      accountKey: getSourceAccount(db, record.account_id).account_key,
      path: r.path,
      folder: r.folder,
      title: r.title,
      createdAt: r.created_at,
      modifiedAt: r.modified_at,
      noteDate: r.note_date,
      dateSource: r.date_source,
      timestamp: r.timestamp,
      context: r.context,
      properties: JSON.parse(r.properties_json) as ObsidianProperty[],
      propertiesState: r.properties_state,
      tags: tags.map((t) => ({ tag: t.tag, origin: t.origin })),
      links: links.map((l) => ({
        target: l.target,
        subpath: l.subpath,
        display: l.display,
        embed: !!l.embed,
        origin: l.origin,
      })),
      removedAt: r.removed_at,
      removedReason: r.removed_reason,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.provider_revision === null ? {} : { providerRevision: r.provider_revision }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'obsidian-transaction-required');
    // Tags and links cascade with the note.
    stmt(db, 'DELETE FROM obsidian_notes WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope(db, account, scope, after, limit): SourceRecord[] {
    validateScope(scope);
    return enumerateScopeByTable(db, 'obsidian_notes', account, scope, after, limit);
  },
};

/** The vault's name as Brief shows it (its folder name), or null before it is bound. */
export function obsidianVaultName(db: Db, accountId: string): string | null {
  return (
    (stmt(db, 'SELECT name FROM obsidian_vaults WHERE account_id=?').get(accountId) as { name: string } | undefined)
      ?.name ?? null
  );
}

// ─── The stored file list (D95) ─────────────────────────────────────────────

/** A row of obsidian_files as a check reads it, with the note's native key. */
export interface ObsidianStoredFile {
  path: string;
  kind: 'note' | 'file';
  inode: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  sha256: string | null;
  state: 'ok' | 'unreadable' | 'not-downloaded' | 'over-limit';
  excluded: boolean;
  nativeKey: string | null;
}
/** A row a check writes. `nativeKey` names the note it maps to. */
export interface ObsidianFileRow extends Omit<ObsidianStoredFile, 'nativeKey'> {
  nameKey: string;
  nativeKey: string | null;
}
/** A note's row, committed with the note; `replaces` is its path before a move. */
export interface ObsidianNoteFileRow extends ObsidianFileRow {
  replaces: string | null;
}

export function obsidianFileList(db: Db, accountId: string): Map<string, ObsidianStoredFile> {
  const rows = stmt(
    db,
    `SELECT f.path,f.kind,f.inode,f.size,f.mtime_ns,f.ctime_ns,f.sha256,f.state,f.excluded,r.native_key
    FROM obsidian_files f LEFT JOIN source_records r ON r.id=f.record_id WHERE f.account_id=?`,
  ).all(accountId) as Array<{
    path: string;
    kind: 'note' | 'file';
    inode: string;
    size: number;
    mtime_ns: string;
    ctime_ns: string;
    sha256: string | null;
    state: ObsidianStoredFile['state'];
    excluded: number;
    native_key: string | null;
  }>;
  return new Map(
    rows.map((r) => [
      r.path,
      {
        path: r.path,
        kind: r.kind,
        inode: r.inode,
        size: r.size,
        mtimeNs: r.mtime_ns,
        ctimeNs: r.ctime_ns,
        sha256: r.sha256,
        state: r.state,
        excluded: !!r.excluded,
        nativeKey: r.native_key,
      },
    ]),
  );
}

/** Notes removed as missing, by their last path, that no stored file holds: a file there again restores them. */
export function obsidianRemovedByPath(db: Db, accountId: string): Map<string, string> {
  const rows = stmt(
    db,
    `SELECT n.path,n.native_key FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id
    WHERE n.account_id=? AND r.state='live' AND n.removed_reason='missing'
      AND NOT EXISTS(SELECT 1 FROM obsidian_files f WHERE f.account_id=n.account_id AND f.path=n.path)
    ORDER BY n.removed_at ASC`,
  ).all(accountId) as Array<{ path: string; native_key: string }>;
  // The latest removal at a path wins.
  return new Map(rows.map((r) => [r.path, r.native_key]));
}

function recordOf(db: Db, accountId: string, nativeKey: string | null): string | null {
  if (nativeKey === null) return null;
  return (
    (
      stmt(db, 'SELECT id FROM source_records WHERE account_id=? AND native_key=?').get(accountId, nativeKey) as
        { id: string } | undefined
    )?.id ?? null
  );
}

/**
 * Upsert rows of the file list. A note row without a committed record keeps no record link. The row of a note
 * deleted from Brief is never stored again: its vault path is the note's title (retain-deleted-source-records).
 */
export function writeObsidianFileRows(db: Db, accountId: string, rows: readonly ObsidianFileRow[]): void {
  const accountKey = getSourceAccount(db, accountId).account_key;
  const upsert = stmt(
    db,
    `INSERT INTO obsidian_files(account_id,path,kind,name_key,inode,size,mtime_ns,ctime_ns,sha256,record_id,state,excluded)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,path) DO UPDATE SET kind=excluded.kind,name_key=excluded.name_key,inode=excluded.inode,
    size=excluded.size,mtime_ns=excluded.mtime_ns,ctime_ns=excluded.ctime_ns,sha256=excluded.sha256,record_id=excluded.record_id,
    state=excluded.state,excluded=excluded.excluded`,
  );
  for (const r of rows) {
    if (r.kind === 'note' && isSourceIdentitySuppressed(db, 'obsidian', accountKey, vaultPathAlias(r.path))) continue;
    const record = r.kind === 'note' ? recordOf(db, accountId, r.nativeKey) : null;
    upsert.run(
      accountId,
      r.path,
      r.kind,
      r.nameKey,
      r.inode,
      r.size,
      r.mtimeNs,
      r.ctimeNs,
      r.kind === 'note' ? r.sha256 : null,
      record,
      r.state,
      Number(r.excluded),
    );
  }
}

export function deleteObsidianFiles(db: Db, accountId: string, paths: readonly string[]): void {
  const remove = stmt(db, 'DELETE FROM obsidian_files WHERE account_id=? AND path=?');
  for (const path of paths) remove.run(accountId, path);
}

/**
 * The repository one check publishes through: the plain one, plus each note's
 * file-list row committed in the same transaction as the note (D95). A note
 * republished as missing leaves the list; one excluded is flagged there.
 * `written` collects the records this check wrote, for link resolution.
 */
export function obsidianCheckRepository(
  pending: { get(nativeKey: string): ObsidianNoteFileRow | undefined },
  written: Set<string>,
): SourceRepository {
  return {
    ...obsidianRepository,
    sighted(db, record, stored) {
      const p = stored.payload;
      if (p.source !== 'obsidian') return;
      written.add(record.id);
      const row = pending.get(p.nativeKey);
      if (row) {
        if (row.replaces) deleteObsidianFiles(db, record.account_id, [row.replaces]);
        writeObsidianFileRows(db, record.account_id, [row]);
      } else if (p.removedReason === 'missing') {
        stmt(db, 'DELETE FROM obsidian_files WHERE account_id=? AND record_id=?').run(record.account_id, record.id);
      } else if (p.removedReason === 'excluded') {
        stmt(db, 'UPDATE obsidian_files SET excluded=1 WHERE account_id=? AND record_id=?').run(
          record.account_id,
          record.id,
        );
      }
    },
  };
}

// ─── The vault binding and its state ────────────────────────────────────────

export interface ObsidianVault {
  account_id: string;
  path: string;
  device: string;
  inode: string;
  epoch: string;
  name: string;
  context: 'personal' | 'work' | 'ambiguous';
  exclusions_json: string;
  bound_at: number;
}
export function obsidianVault(db: Db, accountId: string): ObsidianVault | undefined {
  return stmt(db, 'SELECT * FROM obsidian_vaults WHERE account_id=?').get(accountId) as ObsidianVault | undefined;
}
export function obsidianVaults(db: Db): ObsidianVault[] {
  return stmt(db, 'SELECT * FROM obsidian_vaults ORDER BY name,account_id').all() as ObsidianVault[];
}
export function setObsidianExclusions(db: Db, accountId: string, filters: readonly string[]): void {
  stmt(db, 'UPDATE obsidian_vaults SET exclusions_json=? WHERE account_id=?').run(JSON.stringify(filters), accountId);
}

export type ObsidianAccessState = 'connected' | 'permission-needed' | 'unavailable' | 'replaced';
export interface ObsidianAccountState {
  access_state: ObsidianAccessState;
  last_walk_at: number | null;
  note_count: number;
  file_count: number;
  invalid_exclusions_json: string;
  error_code: string | null;
  updated_at: number;
}
export function obsidianAccountState(db: Db, accountId: string): ObsidianAccountState | undefined {
  return stmt(db, 'SELECT * FROM obsidian_account_state WHERE account_id=?').get(accountId) as
    ObsidianAccountState | undefined;
}
export function setObsidianAccountState(
  db: Db,
  accountId: string,
  state: Partial<Omit<ObsidianAccountState, 'updated_at'>>,
  now: number,
): void {
  const current = obsidianAccountState(db, accountId);
  const next = {
    access_state: 'connected' as ObsidianAccessState,
    last_walk_at: null,
    note_count: 0,
    file_count: 0,
    invalid_exclusions_json: '[]',
    error_code: null,
    ...current,
    ...state,
    updated_at: now,
  };
  stmt(
    db,
    `INSERT INTO obsidian_account_state(account_id,access_state,last_walk_at,note_count,file_count,invalid_exclusions_json,error_code,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET access_state=excluded.access_state,last_walk_at=excluded.last_walk_at,
    note_count=excluded.note_count,file_count=excluded.file_count,invalid_exclusions_json=excluded.invalid_exclusions_json,
    error_code=excluded.error_code,updated_at=excluded.updated_at`,
  ).run(
    accountId,
    next.access_state,
    next.last_walk_at,
    next.note_count,
    next.file_count,
    next.invalid_exclusions_json,
    next.error_code,
    next.updated_at,
  );
}

// ─── Link resolution (D97) ──────────────────────────────────────────────────

interface Candidate {
  path: string;
  excluded: boolean;
}
const fold = (s: string): string => s.normalize('NFC').toLowerCase();

/**
 * What a link target resolves to among candidates of one kind, the way
 * Obsidian resolves: a target with a folder matches that path suffix; a bare
 * name matches by name; several matches are ambiguous; none is unresolved;
 * only excluded matches make it excluded. A note is compared without `.md`.
 */
export function resolveTarget(
  target: string,
  candidates: readonly Candidate[],
  note: boolean,
): { resolution: 'resolved' | 'ambiguous' | 'unresolved' | 'excluded'; path: string | null } {
  const bare = (p: string): string => fold(note ? p.replace(/\.md$/i, '') : p);
  const want = bare(target.replace(/^\/+/, ''));
  const matching = candidates.filter((c) => {
    const have = bare(c.path);
    return have === want || have.endsWith(`/${want}`);
  });
  const live = matching.filter((c) => !c.excluded);
  if (live.length === 1) return { resolution: 'resolved', path: live[0]!.path };
  if (live.length > 1) return { resolution: 'ambiguous', path: null };
  return { resolution: matching.length ? 'excluded' : 'unresolved', path: null };
}

/**
 * Re-resolve links from stored text, never re-reading a file and never making
 * a revision: the links whose target name is one of `names` (a note or file
 * added, removed or renamed), and every link of the notes in `records`.
 * Bounded pages; database work only.
 */
export function resolveObsidianLinks(
  db: Db,
  accountId: string,
  scope: { names?: Iterable<string>; records?: Iterable<string>; all?: boolean },
): number {
  const names = [...new Set(scope.names ?? [])];
  const records = [...new Set(scope.records ?? [])];
  const links: Array<{
    record_id: string;
    ordinal: number;
    target: string;
    target_key: string;
    resolution: string;
    target_path: string | null;
  }> = [];
  const select = 'SELECT record_id,ordinal,target,target_key,resolution,target_path FROM obsidian_note_links';
  if (scope.all) links.push(...(stmt(db, `${select} WHERE account_id=?`).all(accountId) as typeof links));
  else {
    for (let i = 0; i < names.length; i += 500) {
      const part = names.slice(i, i + 500);
      links.push(
        ...(db
          .prepare(`${select} WHERE account_id=? AND target_key IN (${part.map(() => '?').join(',')})`)
          .all(accountId, ...part) as typeof links),
      );
    }
    for (let i = 0; i < records.length; i += 500) {
      const part = records.slice(i, i + 500);
      links.push(
        ...(db
          .prepare(`${select} WHERE account_id=? AND record_id IN (${part.map(() => '?').join(',')})`)
          .all(accountId, ...part) as typeof links),
      );
    }
  }
  const noteCandidates = stmt(
    db,
    `SELECT n.path,n.removed_reason FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id
    WHERE n.account_id=? AND n.name_key=? AND r.state='live' AND (n.removed_at IS NULL OR n.removed_reason='excluded')`,
  );
  const fileCandidates = stmt(
    db,
    "SELECT path,excluded FROM obsidian_files WHERE account_id=? AND name_key=? AND kind='file'",
  );
  const update = stmt(db, 'UPDATE obsidian_note_links SET resolution=?,target_path=? WHERE record_id=? AND ordinal=?');
  const cache = new Map<string, Candidate[]>();
  let changed = 0;
  const seen = new Set<string>();
  db.transaction(() => {
    for (const l of links) {
      const id = `${l.record_id}:${l.ordinal}`;
      if (seen.has(id)) continue;
      seen.add(id);
      let files = cache.get(`f:${l.target_key}`);
      if (!files) {
        files = (fileCandidates.all(accountId, l.target_key) as Array<{ path: string; excluded: number }>).map((c) => ({
          path: c.path,
          excluded: !!c.excluded,
        }));
        cache.set(`f:${l.target_key}`, files);
      }
      let notes = cache.get(`n:${l.target_key}`);
      if (!notes) {
        notes = (
          noteCandidates.all(accountId, l.target_key) as Array<{ path: string; removed_reason: string | null }>
        ).map((c) => ({ path: c.path, excluded: c.removed_reason === 'excluded' }));
        cache.set(`n:${l.target_key}`, notes);
      }
      // A file named exactly so (`diagram.png`) first, else a note (`Meeting 2024.03.12`, `Plan.md`).
      const asFile = /\.md$/i.test(l.target) ? null : resolveTarget(l.target, files, false);
      const r = asFile && asFile.resolution !== 'unresolved' ? asFile : resolveTarget(l.target, notes, true);
      if (r.resolution !== l.resolution || r.path !== l.target_path) {
        update.run(r.resolution, r.path, l.record_id, l.ordinal);
        changed++;
      }
    }
  })();
  return changed;
}

/**
 * Bind an account to its vault folder (D99): canonical path, device and inode.
 * A new binding (a first Connect, or a Reimport of a replaced vault) takes a
 * new epoch; the user's context and the last exclusions carry over.
 */
export function bindObsidianVault(
  db: Db,
  accountId: string,
  v: { path: string; device: string; inode: string; name: string; context?: ObsidianVault['context'] },
  now: number,
): ObsidianVault {
  requireSource(getSourceAccount(db, accountId).source === 'obsidian', 'source-mismatch');
  const current = obsidianVault(db, accountId);
  if (current && current.path === v.path && current.device === v.device && current.inode === v.inode) {
    if (v.context && v.context !== current.context)
      stmt(db, 'UPDATE obsidian_vaults SET context=? WHERE account_id=?').run(v.context, accountId);
    stmt(db, 'UPDATE obsidian_vaults SET name=? WHERE account_id=?').run(v.name, accountId);
    return obsidianVault(db, accountId)!;
  }
  stmt(
    db,
    `INSERT INTO obsidian_vaults(account_id,path,device,inode,epoch,name,context,exclusions_json,bound_at) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(account_id) DO UPDATE SET path=excluded.path,device=excluded.device,inode=excluded.inode,epoch=excluded.epoch,name=excluded.name,
    context=excluded.context,bound_at=excluded.bound_at`,
  ).run(
    accountId,
    v.path,
    v.device,
    v.inode,
    randomUUID(),
    v.name,
    v.context ?? current?.context ?? 'ambiguous',
    current?.exclusions_json ?? '[]',
    now,
  );
  return obsidianVault(db, accountId)!;
}

// ─── Reads for Ask and Content ──────────────────────────────────────────────

export interface ObsidianNoteLink {
  target: string;
  subpath: string | null;
  display: string | null;
  embed: boolean;
  origin: 'property' | 'body';
  resolution: 'resolved' | 'unresolved' | 'ambiguous' | 'excluded';
  /** A resolved link to a live note: its record, which get_record reads next. */
  note: { recordId: string; title: string } | null;
  /** A resolved link to another file of the vault (an attachment): its vault-relative path. */
  file: string | null;
}

/**
 * A note's links with what each resolves to (D97). A link resolves to a note
 * only while that note is live and not removed; nothing crosses vaults, and no
 * absolute path is returned.
 */
export function obsidianNoteLinks(db: Db, recordId: string): ObsidianNoteLink[] {
  const rows = stmt(
    db,
    `SELECT l.target,l.subpath,l.display,l.embed,l.origin,l.resolution,l.target_path,
      n.record_id note_id,n.title note_title,f.kind file_kind
    FROM obsidian_note_links l
    LEFT JOIN obsidian_notes n ON n.account_id=l.account_id AND n.path=l.target_path AND n.removed_at IS NULL
      AND EXISTS(SELECT 1 FROM source_records r WHERE r.id=n.record_id AND r.state='live')
    LEFT JOIN obsidian_files f ON f.account_id=l.account_id AND f.path=l.target_path
    WHERE l.record_id=? ORDER BY l.ordinal`,
  ).all(recordId) as Array<{
    target: string;
    subpath: string | null;
    display: string | null;
    embed: number;
    origin: 'property' | 'body';
    resolution: ObsidianNoteLink['resolution'];
    target_path: string | null;
    note_id: string | null;
    note_title: string | null;
    file_kind: string | null;
  }>;
  return rows.map((r) => ({
    target: r.target,
    subpath: r.subpath,
    display: r.display,
    embed: !!r.embed,
    origin: r.origin,
    resolution: r.resolution === 'resolved' && !r.note_id && r.file_kind !== 'file' ? 'unresolved' : r.resolution,
    note: r.resolution === 'resolved' && r.note_id ? { recordId: r.note_id, title: r.note_title ?? r.target } : null,
    file: r.resolution === 'resolved' && !r.note_id && r.file_kind === 'file' ? r.target_path : null,
  }));
}

/** What `get_record` adds for a note: its vault, folder, date, times, tags, typed properties and links. */
export function obsidianNoteFacts(db: Db, recordId: string) {
  const n = stmt(
    db,
    `SELECT n.account_id,n.folder,n.note_date,n.date_source,n.created_at,n.modified_at,n.properties_json,n.properties_state,v.name vault
    FROM obsidian_notes n LEFT JOIN obsidian_vaults v ON v.account_id=n.account_id WHERE n.record_id=?`,
  ).get(recordId) as
    | {
        account_id: string;
        folder: string;
        note_date: string;
        date_source: string;
        created_at: number | null;
        modified_at: number | null;
        properties_json: string;
        properties_state: string;
        vault: string | null;
      }
    | undefined;
  if (!n) return undefined;
  const tags = stmt(db, 'SELECT tag,origin FROM obsidian_note_tags WHERE record_id=? ORDER BY ordinal').all(
    recordId,
  ) as Array<{ tag: string; origin: string }>;
  return {
    vault: n.vault ?? '',
    folder: n.folder,
    noteDate: n.note_date,
    dateSource: n.date_source,
    createdAt: n.created_at === null ? null : new Date(n.created_at).toISOString(),
    modifiedAt: n.modified_at === null ? null : new Date(n.modified_at).toISOString(),
    tags: tags.map((t) => ({ tag: t.tag, origin: t.origin })),
    properties: JSON.parse(n.properties_json) as ObsidianProperty[],
    propertiesState: n.properties_state,
    links: obsidianNoteLinks(db, recordId),
  };
}
