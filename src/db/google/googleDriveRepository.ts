/**
 * Google Drive file metadata, plus the text of an explicit read while it matches the file's current provider version
 * (complete-uat-ws05-search-drive D6). File bytes, exports and preview bytes never enter this table.
 */
import type { Db } from '../index';
export function googleDrivePreviewFile(
  db: Db,
  recordId: string,
  accountId: string,
): { file_id: string; mime_type: string } | undefined {
  return db
    .prepare('SELECT file_id,mime_type FROM google_drive_files WHERE record_id=? AND account_id=?')
    .get(recordId, accountId) as { file_id: string; mime_type: string } | undefined;
}
export function googleDriveWebViewLink(
  db: Db,
  recordId: string,
  accountId: string,
): { web_view_link: string | null } | undefined {
  return db
    .prepare('SELECT web_view_link FROM google_drive_files WHERE record_id=? AND account_id=?')
    .get(recordId, accountId) as { web_view_link: string | null } | undefined;
}
import { stmt } from '../statements';
import {
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import type { SourceRecord } from '../source/sourceRecords';
import { requireSource, type SnapshotScope, type SourcePayload, type SourcePayloads } from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';

type Payload = SourcePayloads['google-drive'];
interface FileRow extends NormalizedColumns {
  file_id: string;
  title: string;
  mime_type: string;
  description: string | null;
  owner_names_json: string;
  owner_emails_json: string;
  parent_ids_json: string;
  parent_names_json: string;
  created_at: number | null;
  modified_at: number | null;
  size: number | null;
  web_view_link: string | null;
  provider_revision: string | null;
  owned_by_me: number | null;
  read_provider_revision: string | null;
  read_body: string | null;
  read_body_status: 'ok' | 'partial' | 'source-empty' | null;
  read_at: number | null;
  context: Payload['context'];
  timestamp: number | null;
}

/** Resolve the current folder titles when reading, so scan order and renames do
 * not leave a child's denormalized parent-name snapshot stale. */
export function driveParentNames(db: Db, accountId: string, parentIds: readonly string[]): string[] {
  const ids = parentIds.slice(0, 20).filter(Boolean);
  if (!ids.length) return [];
  const rows = stmt(
    db,
    `SELECT f.file_id, f.title FROM google_drive_files f
    JOIN source_records r ON r.id=f.record_id
    WHERE f.account_id=? AND f.mime_type='application/vnd.google-apps.folder' AND r.state='live'
      AND f.file_id IN (${ids.map(() => '?').join(',')})`,
  ).all(accountId, ...ids) as Array<{ file_id: string; title: string }>;
  const names = new Map(rows.map((row) => [row.file_id, row.title]));
  return ids.flatMap((id) => names.get(id) ?? []);
}

const readColumns = new WeakMap<Db, boolean>();
/** Whether the profile has migration 085's Drive ownership and read columns. */
function hasReadColumns(db: Db): boolean {
  let known = readColumns.get(db);
  if (known === undefined) {
    known = (db.prepare('PRAGMA table_info(google_drive_files)').all() as { name: string }[]).some(
      (c) => c.name === 'read_body',
    );
    readColumns.set(db, known);
  }
  return known;
}

export const googleDriveRepository: SourceRepository = {
  source: 'google-drive',
  publicationPolicy: 'per-page',
  validateScope(_scope: SnapshotScope): void {
    // A partial provider list is never deletion evidence.
    requireSource(false, 'unsupported-google-drive-snapshot');
  },
  write(db: Db, record: SourceRecord, stored: StoredSource): void {
    requireSource(db.inTransaction, 'google-drive-transaction-required');
    const p = stored.payload;
    requireSource(record.kind === 'google-drive' && p.source === 'google-drive', 'source-mismatch');
    requireSource(record.native_key === p.fileId, 'google-drive-native-key-mismatch');
    const read = p.readProviderRevision !== undefined;
    requireSource(read || (p.body === '' && p.bodyStatus === 'not-downloaded'), 'google-drive-body-forbidden');
    upsertColumns(
      db,
      'google_drive_files',
      {
        record_id: record.id,
        account_id: record.account_id,
        native_key: record.native_key,
        file_id: p.fileId,
        title: p.title ?? p.fileId,
        mime_type: p.mimeType,
        description: p.description,
        owner_names_json: JSON.stringify(p.ownerNames),
        owner_emails_json: JSON.stringify(p.ownerEmails),
        parent_ids_json: JSON.stringify(p.parentIds),
        parent_names_json: JSON.stringify(p.parentNames),
        created_at: p.createdAt,
        modified_at: p.modifiedAt,
        size: p.size,
        web_view_link: p.webViewLink,
        provider_revision: p.providerRevision ?? null,
        // A profile before migration 085 (only migration tests seed one) has no ownership or read columns.
        ...(hasReadColumns(db)
          ? {
              owned_by_me: p.ownedByMe === undefined ? null : p.ownedByMe ? 1 : 0,
              read_provider_revision: read ? p.readProviderRevision! : null,
              read_body: read ? p.body : null,
              read_body_status: read ? (p.bodyStatus as 'ok' | 'partial' | 'source-empty') : null,
              read_at: read ? (p.readAt ?? null) : null,
            }
          : {}),
        context: p.context,
        timestamp: p.timestamp,
        ...normalizedColumns(stored.normalized),
      },
      ['account_id', 'native_key'],
    );
  },
  readStored(db: Db, record: SourceRecord): StoredSource | undefined {
    const row = stmt(db, 'SELECT * FROM google_drive_files WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as FileRow | undefined;
    if (!row) return;
    const payload: Payload = {
      source: 'google-drive',
      nativeKey: record.native_key,
      fileId: row.file_id,
      context: row.context,
      title: row.title,
      timestamp: row.timestamp,
      body: row.read_body ?? '',
      bodyFormat: 'text',
      bodyStatus: row.read_body_status ?? 'not-downloaded',
      mimeType: row.mime_type,
      description: row.description,
      ownerNames: JSON.parse(row.owner_names_json) as string[],
      ownerEmails: JSON.parse(row.owner_emails_json) as string[],
      parentIds: JSON.parse(row.parent_ids_json) as string[],
      parentNames: driveParentNames(db, record.account_id, JSON.parse(row.parent_ids_json) as string[]),
      createdAt: row.created_at,
      modifiedAt: row.modified_at,
      size: row.size,
      webViewLink: row.web_view_link,
      ...(row.provider_revision === null ? {} : { providerRevision: row.provider_revision }),
      ...(row.owned_by_me === null ? {} : { ownedByMe: row.owned_by_me === 1 }),
      ...(row.read_provider_revision === null
        ? {}
        : {
            readProviderRevision: row.read_provider_revision,
            ...(row.read_at === null ? {} : { readAt: row.read_at }),
          }),
    };
    return { payload, normalized: readNormalized(row) };
  },
  /**
   * complete-uat-ws05-search-drive D6 (REV-18): metadata delivered for the very file version a read was taken from
   * keeps that read text (a rescan or an unrelated change re-delivers it); any other version drops it, so stale text
   * is never served as current. `gstack-shortcut(dec-drive-version-staleness)`: Drive's `version` also moves on a
   * rename, so a renamed file needs a new read (known cost: one extra read after a metadata-only change).
   */
  carryForward(db: Db, record: SourceRecord, payload: SourcePayload): SourcePayload {
    if (payload.source !== 'google-drive' || payload.readProviderRevision !== undefined || payload.body !== '')
      return payload;
    const row = stmt(
      db,
      `SELECT read_provider_revision,read_body,read_body_status,read_at FROM google_drive_files
       WHERE record_id=? AND account_id=?`,
    ).get(record.id, record.account_id) as
      Pick<FileRow, 'read_provider_revision' | 'read_body' | 'read_body_status' | 'read_at'> | undefined;
    if (!row?.read_provider_revision || row.read_provider_revision !== payload.providerRevision) return payload;
    return {
      ...payload,
      body: row.read_body ?? '',
      bodyStatus: row.read_body_status ?? 'ok',
      readProviderRevision: row.read_provider_revision,
      ...(row.read_at === null ? {} : { readAt: row.read_at }),
    };
  },
  /**
   * complete-uat-ws05-search-drive D4 (REV-28): a file the account owns cannot lose access, so Google's not-found
   * means it was deleted; any other file (shared with the account, or in a shared drive) is Access lost. When
   * Google never reported ownership (a file acquired before 085), the account's address among the owners decides.
   */
  unreachableState(db: Db, record: SourceRecord): 'deleted-at-source' | 'access-lost' {
    const row = stmt(
      db,
      `SELECT f.owned_by_me owned,f.owner_emails_json emails,a.account_key key FROM google_drive_files f
       JOIN source_accounts a ON a.id=f.account_id WHERE f.record_id=? AND f.account_id=?`,
    ).get(record.id, record.account_id) as { owned: number | null; emails: string; key: string } | undefined;
    if (!row) return 'access-lost';
    const owned =
      row.owned === null
        ? (JSON.parse(row.emails) as string[]).some((email) => email.toLowerCase() === row.key.toLowerCase())
        : row.owned === 1;
    return owned ? 'deleted-at-source' : 'access-lost';
  },
  remove(db: Db, record: SourceRecord): void {
    requireSource(db.inTransaction, 'google-drive-transaction-required');
    stmt(db, 'DELETE FROM google_drive_files WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope(db: Db, accountId: string, scope: SnapshotScope, afterId: string, limit: number): SourceRecord[] {
    requireSource(scope.kind === 'account', 'unsupported-google-drive-snapshot');
    return stmt(
      db,
      `SELECT r.* FROM source_records r JOIN google_drive_files f ON f.record_id=r.id
      WHERE r.account_id=? AND r.kind='google-drive' AND r.state='live' AND r.id>? ORDER BY r.id LIMIT ?`,
    ).all(accountId, afterId, limit) as SourceRecord[];
  },
};
