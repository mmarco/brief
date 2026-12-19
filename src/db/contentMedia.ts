/** Focused reader metadata; no bodies, inline MIME bytes, index or provider access. */
import type { Db } from './index';
import { stmt } from './statements';
import { getSourceRecord, retainedDeletedSql } from './source/sourceRecords';
import type { ContentMediaSource } from '../shared/web/contentMedia';
import { CONTENT_MEDIA_SOURCES } from '../shared/web/contentMedia';
import { OUTLOOK_HELD_SQL } from './outlook-mail/outlookMail';
import { outlookCopySql } from './source/mailAttachmentPolicy';
import { hasRetainedVersionStore } from './source/sourceLifecycle';

export interface ContentMediaFile {
  id: string;
  filename: string;
  mime: string | null;
  uti: string | null;
  fingerprint: string;
  state: string;
  relativePath: string | null;
  bytes: number | null;
  digest: string | null;
}
export interface ContentMediaRead {
  recordId: string;
  accountId: string;
  source: ContentMediaSource;
  revision: number;
  /**
   * The record's lifecycle epoch and the retained version its media belongs to (retain-deleted-source-records): a
   * grant is bound to both, so a lifecycle transition or a new version revokes it. Null version: nothing retained.
   */
  epoch: number;
  versionId: string | null;
  /** The record is retained Deleted at source: only its retained detail reader may show its held copies. */
  deletedAtSource: boolean;
  files: ContentMediaFile[];
}

/** The lifecycle facts a media grant is bound to; a record with no lifecycle row is current at epoch 0. */
function mediaLifecycle(
  db: Db,
  id: string,
): { state: string; epoch: number; versionId: string | null; retained: boolean } {
  if (!hasRetainedVersionStore(db)) return { state: 'current', epoch: 0, versionId: null, retained: false };
  const row = stmt(
    db,
    `SELECT state,epoch,current_version_id versionId,${retainedDeletedSql('?')} retained FROM source_record_lifecycle WHERE record_id=?`,
  ).get(id, id) as { state: string; epoch: number; versionId: string | null; retained: number } | undefined;
  return row
    ? { state: row.state, epoch: row.epoch, versionId: row.versionId, retained: row.retained === 1 }
    : { state: 'current', epoch: 0, versionId: null, retained: false };
}

/**
 * The record whose media may be displayed, or null. A current record of a live, held message; with
 * `retained: true` (the retained detail reader, never a thumbnail lease, a citation or a saved copy) also a record
 * retained Deleted at source, whose already-held copies stay viewable (content-media "Deleted at source with copied
 * file"). Never a record whose Delete from Brief was accepted, one of an account being deleted, or a deletion Brief
 * holds no retained version of.
 */
export function currentMediaRecord(
  db: Db,
  id: string,
  options: { retained?: boolean } = {},
): Omit<ContentMediaRead, 'files'> | null {
  const r = getSourceRecord(db, id);
  if (!r || !(CONTENT_MEDIA_SOURCES as readonly string[]).includes(r.kind)) return null;
  const lifecycle = mediaLifecycle(db, id);
  if (lifecycle.state === 'deleted-from-brief') return null;
  const deletedAtSource = lifecycle.state === 'deleted-at-source';
  if (deletedAtSource ? !(options.retained && lifecycle.retained) : r.state !== 'live') return null;
  const c = stmt(db, 'SELECT phase FROM source_connections WHERE account_id=?').get(r.account_id) as
    { phase: string } | undefined;
  if (!c || c.phase === 'deleting') return null;
  if (r.kind === 'whatsapp') {
    const m = stmt(db, 'SELECT deleted_at FROM whatsapp_messages WHERE record_id=?').get(id) as
      { deleted_at: number | null } | undefined;
    // A tombstone is only media history when Brief retains the message Deleted at source.
    if (!m || (m.deleted_at !== null && !deletedAtSource)) return null;
  }
  // A message outside the held folders is not shown in Content, so it has no media either (D142).
  if (
    r.kind === 'outlook-mail' &&
    !stmt(db, `SELECT 1 FROM outlook_mail_messages m WHERE m.record_id=? AND ${OUTLOOK_HELD_SQL}`).get(id)
  )
    return null;
  return {
    recordId: id,
    accountId: r.account_id,
    source: r.kind as ContentMediaSource,
    revision: r.revision,
    epoch: lifecycle.epoch,
    versionId: lifecycle.versionId,
    deletedAtSource,
  };
}

const mailSql = (
  prefix: 'gmail' | 'apple_mail',
): string => `SELECT a.id,a.filename,a.mime_type mime,NULL uti,a.fingerprint,
  coalesce(d.state,'pending') state,d.relative_path relativePath,d.byte_count bytes,d.digest
  FROM ${prefix}_attachments a JOIN ${prefix}_messages m ON m.record_id=a.record_id
  LEFT JOIN ${prefix}_attachment_downloads d ON d.attachment_id=a.id AND d.account_id=m.account_id AND d.fingerprint=a.fingerprint
  WHERE a.record_id=? AND m.account_id=? AND a.body_format IS NULL ORDER BY a.part_key`;
/**
 * A WhatsApp tombstone's kept copies are listed only while Brief retains the message Deleted at source (its
 * acquired version): a tombstone with no retained version (acquired before versions existed) lists nothing.
 */
const RETAINED_TOMBSTONE = retainedDeletedSql('m.record_id');
const queries = {
  gmail: mailSql('gmail'),
  'apple-mail': mailSql('apple_mail'),
  imessage: `SELECT a.id,coalesce(nullif(a.transfer_name,''),a.filename,'') filename,a.mime_type mime,a.uti,a.fingerprint,
    coalesce(d.state,'pending') state,d.relative_path relativePath,d.byte_count bytes,d.digest
    FROM imessage_attachments a JOIN imessage_messages m ON m.record_id=a.record_id
    LEFT JOIN imessage_attachment_copies d ON d.attachment_id=a.id AND d.account_id=m.account_id AND d.fingerprint=a.fingerprint
    WHERE a.record_id=? AND m.account_id=? ORDER BY a.ordinal`,
  whatsapp: `SELECT a.id,coalesce(a.filename,'') filename,a.mime_type mime,NULL uti,a.fingerprint,
    coalesce(d.state,'pending') state,d.relative_path relativePath,d.byte_count bytes,d.digest
    FROM whatsapp_attachments a JOIN whatsapp_messages m ON m.record_id=a.record_id
    LEFT JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id AND d.account_id=m.account_id AND d.fingerprint=a.fingerprint
    WHERE a.record_id=? AND m.account_id=? AND (m.deleted_at IS NULL OR ${RETAINED_TOMBSTONE}) ORDER BY a.ordinal`,
  // Outlook: file attachments and attached emails (their MIME); a cloud link is never downloaded, so never media.
  'outlook-mail': `SELECT a.id,${outlookCopySql('d').name} filename,${outlookCopySql('d').mime} mime,NULL uti,a.fingerprint,
    coalesce(d.state,'pending') state,d.relative_path relativePath,d.byte_count bytes,d.digest
    FROM outlook_mail_attachments a JOIN outlook_mail_messages m ON m.record_id=a.record_id
    LEFT JOIN outlook_mail_attachment_downloads d ON d.attachment_id=a.id AND d.account_id=m.account_id AND d.fingerprint=a.fingerprint
    WHERE a.record_id=? AND m.account_id=? AND a.kind<>'reference' ORDER BY a.attachment_key`,
  // Slack (D120): a downloaded file's private copy, like WhatsApp's; a file Slack serves no bytes for is unavailable.
  slack: `SELECT a.id,coalesce(nullif(a.name,''),a.title,'') filename,a.mime_type mime,NULL uti,a.fingerprint,
    coalesce(d.state,'pending') state,d.relative_path relativePath,d.byte_count bytes,d.digest
    FROM slack_attachments a JOIN slack_messages m ON m.record_id=a.record_id
    LEFT JOIN slack_attachment_downloads d ON d.attachment_id=a.id AND d.account_id=m.account_id AND d.fingerprint=a.fingerprint
    WHERE a.record_id=? AND m.account_id=? ORDER BY a.ordinal`,
};

/**
 * An Obsidian vault file's declared type is its extension, as Obsidian's own
 * (vault files carry no provider type). sourceMediaType still decides what
 * displays; the protocol serves with nosniff (D104).
 */
const VAULT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  pdf: 'application/pdf',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  csv: 'text/csv',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
};
export const vaultFileMime = (path: string): string | null =>
  VAULT_MIME[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? null;

/**
 * A note's embeds resolved to vault files (not notes, not excluded), in embed
 * order, one per file (D104). Each is `available` only in a live note of an
 * enabled, readable vault; otherwise it names why, and main never opens it.
 * The fingerprint is the file's identity at the last check.
 */
function obsidianMedia(db: Db, id: string, accountId: string): ContentMediaFile[] {
  const note = stmt(db, 'SELECT removed_at FROM obsidian_notes WHERE record_id=?').get(id) as
    { removed_at: number | null } | undefined;
  const enabled =
    (
      stmt(db, 'SELECT enabled FROM source_connections WHERE account_id=?').get(accountId) as
        { enabled: number } | undefined
    )?.enabled === 1;
  const access =
    (
      stmt(db, 'SELECT access_state FROM obsidian_account_state WHERE account_id=?').get(accountId) as
        { access_state: string } | undefined
    )?.access_state ?? 'connected';
  const blocked =
    !note || note.removed_at !== null
      ? 'note-removed'
      : !enabled
        ? 'disconnected'
        : access !== 'connected'
          ? 'vault-unavailable'
          : null;
  const rows = stmt(
    db,
    `SELECT l.embed_id id,f.path,f.inode,f.size,f.mtime_ns,f.state FROM obsidian_note_links l
    JOIN obsidian_files f ON f.account_id=l.account_id AND f.path=l.target_path AND f.kind='file' AND f.excluded=0
    WHERE l.record_id=? AND l.account_id=? AND l.embed=1 AND l.resolution='resolved' ORDER BY l.ordinal`,
  ).all(id, accountId) as Array<{
    id: string;
    path: string;
    inode: string;
    size: number;
    mtime_ns: string;
    state: string;
  }>;
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(r.path) && seen.add(r.path))
    .map((r) => ({
      id: r.id,
      filename: r.path.slice(r.path.lastIndexOf('/') + 1),
      mime: vaultFileMime(r.path),
      uti: null,
      fingerprint: `${r.inode}:${r.size}:${r.mtime_ns}`,
      state: blocked ?? (r.state === 'ok' ? 'available' : 'unreadable'),
      relativePath: r.path,
      bytes: r.size,
      digest: null,
    }));
}

/**
 * The detail reader's media of one record: a current record, or one retained Deleted at source (its held copies only;
 * nothing is acquired). Main refuses a retained record's thumbnail lease (`deletedAtSource`).
 */
export function readContentMedia(db: Db, id: string): ContentMediaRead | null {
  return db.transaction(() => {
    const record = currentMediaRecord(db, id, { retained: true });
    if (!record) return null;
    if (record.source === 'obsidian') return { ...record, files: obsidianMedia(db, id, record.accountId) };
    return { ...record, files: stmt(db, queries[record.source]).all(id, record.accountId) as ContentMediaFile[] };
  })();
}

/** Single-attachment currency check in main, never a whole-corpus read. */
export function currentMediaFile(
  db: Db,
  record: Omit<ContentMediaRead, 'files'>,
  id: string,
): ContentMediaFile | undefined {
  if (record.source === 'obsidian')
    return obsidianMedia(db, record.recordId, record.accountId).find((f) => f.id === id);
  const sql = queries[record.source].replace(' ORDER BY', ' AND a.id=? ORDER BY');
  return stmt(db, sql).get(record.recordId, record.accountId, id) as ContentMediaFile | undefined;
}

/** The vault file an embed names, for display or Reveal: its note, account and vault-relative path. */
export function obsidianEmbedFile(
  db: Db,
  embedId: string,
): { recordId: string; accountId: string; path: string; inode: string; size: number; mtimeNs: string } | undefined {
  return stmt(
    db,
    `SELECT l.record_id recordId,l.account_id accountId,f.path,f.inode,f.size,f.mtime_ns mtimeNs FROM obsidian_note_links l
    JOIN obsidian_files f ON f.account_id=l.account_id AND f.path=l.target_path AND f.kind='file' AND f.excluded=0
    WHERE l.embed_id=? AND l.embed=1 AND l.resolution='resolved'`,
  ).get(embedId) as ReturnType<typeof obsidianEmbedFile>;
}
