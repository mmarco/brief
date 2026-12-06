import type { Db } from '../index';
import { isContentBrowsable } from '../source/sourceLifecycle';
import { appleNotesAccounts } from './appleNotes';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { getSourceRecord, retainedDeletedSql } from '../source/sourceRecords';
import { decodeCursor } from '../_cursor';
import { requireSource } from '../../source/contract';
import {
  cleanText as clean,
  cleanTextOrNull,
  MIN_TIMESTAMP,
  afterTimestampCursor,
  afterTimestampCursorArgs,
  timestampCursorOf,
  pageOf,
  listableAccount,
  emptyPage,
} from '../source/inspectionHelpers';
import type {
  InspectionSummary,
  InspectionListRequest,
  InspectionPage,
  InspectionDetail,
  InspectionItem,
  AppleNotesDetail,
} from '../../shared/web/sourceInspection';

export function appleNotesSummaries(db: Db): InspectionSummary[] {
  const accounts = appleNotesAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'apple-notes',
        accountId: null,
        label: 'Apple Notes',
        count: 0,
        enabled: false,
        phase: 'not-imported',
        lastSuccess: null,
        lowerBound: null,
        pendingBodies: 0,
        pendingAttachments: 0,
        failedAttachments: 0,
      },
    ];
  return accounts.map((a) => {
    const c = getSourceConnection(db, a.id);
    const counts = db
      .prepare(
        `SELECT count(*) count,coalesce(sum(n.normalized_status IN
      ('not-downloaded','partial','encrypted','failed')),0) pendingBodies
      FROM apple_notes_notes n JOIN source_records r ON r.id=n.record_id
      WHERE n.account_id=? AND r.state='live'`,
      )
      .get(a.id) as { count: number; pendingBodies: number };
    const cutover = db
      .prepare('SELECT phase,last_success_at lastSuccess FROM apple_notes_cutover_state WHERE account_id=?')
      .get(a.id) as { phase: string; lastSuccess: number | null } | undefined;
    return {
      source: 'apple-notes',
      accountId: a.id,
      label: clean(a.native_key),
      count: phaseHidden(c.phase) ? 0 : counts.count,
      pendingBodies: counts.pendingBodies,
      pendingAttachments: 0,
      failedAttachments: 0,
      enabled: !!c.enabled,
      phase: phaseHidden(c.phase) ? 'cleanup-pending' : (cutover?.phase ?? 'not-imported'),
      lastSuccess: cutover?.lastSuccess ?? null,
      lowerBound: null,
    };
  });
}

export function listAppleNotesContent(db: Db, r: InspectionListRequest): InspectionPage {
  const accountId = listableAccount(db, r, 'apple-notes');
  if (accountId === null) return emptyPage();
  const cursor = r.cursor ? decodeCursor(r.cursor) : null;
  const rows = db
    .prepare(
      `SELECT n.record_id id,n.normalized_title title,n.normalized_preview preview,n.timestamp,n.context
    FROM apple_notes_notes n JOIN source_records sr ON sr.id=n.record_id
    WHERE n.account_id=? AND (sr.state='live' OR ${retainedDeletedSql('sr.id')})
    ${afterTimestampCursor(cursor, 'n.timestamp', 'n.record_id')}
    ORDER BY coalesce(n.timestamp,${MIN_TIMESTAMP}) DESC,n.record_id DESC LIMIT ?`,
    )
    .all(accountId, ...afterTimestampCursorArgs(cursor), r.limit + 1) as Array<
    Omit<InspectionItem, 'source' | 'accountId'>
  >;
  const { items, nextCursor } = pageOf(rows, r.limit, timestampCursorOf);
  return {
    rows: items.map((x) => ({
      ...x,
      source: 'apple-notes',
      accountId,
      title: cleanTextOrNull(x.title),
      preview: clean(x.preview),
    })),
    nextCursor,
  };
}

export function inspectAppleNotes(db: Db, id: string): InspectionDetail | null {
  const record = getSourceRecord(db, id);
  if (!record || record.kind !== 'apple-notes' || !isContentBrowsable(db, record)) return null;
  const c = getSourceConnection(db, record.account_id);
  if (phaseHidden(c.phase)) return null;
  const p = db
    .prepare(
      `SELECT n.timestamp,n.context,n.normalized_title title,n.normalized_preview preview,
    n.normalized_body bodyMd,n.body_format bodyFormat,n.normalized_status bodyStatus,n.deep_link deepLinkUri,
    n.native_key nativeKey,n.created_at createdAt,n.modified_at modifiedAt,n.pinned,
    n.folder_key folderKey,f.name folderName,f.parent_key folderParentKey
    FROM apple_notes_notes n LEFT JOIN apple_notes_folders f
      ON f.account_id=n.account_id AND f.folder_key=n.folder_key WHERE n.record_id=?`,
    )
    .get(id) as
    | (Pick<
        AppleNotesDetail,
        'timestamp' | 'context' | 'title' | 'preview' | 'bodyMd' | 'bodyFormat' | 'bodyStatus' | 'deepLinkUri'
      > & {
        nativeKey: string;
        createdAt: number | null;
        modifiedAt: number | null;
        pinned: number;
        folderKey: string | null;
        folderName: string | null;
        folderParentKey: string | null;
      })
    | undefined;
  requireSource(p, 'source-registry-inconsistent');
  const account = getSourceAccount(db, record.account_id);
  const date = (n: number | null) => (n === null ? 'Not recorded' : new Date(n).toISOString());
  return {
    id,
    source: 'apple-notes',
    accountId: account.id,
    accountLabel: null,
    title: cleanTextOrNull(p.title),
    preview: clean(p.preview),
    timestamp: p.timestamp,
    context: p.context,
    bodyMd: p.bodyMd,
    bodyFormat: p.bodyFormat,
    bodyStatus: p.bodyStatus,
    deepLinkUri: p.deepLinkUri,
    participants: [],
    enabled: !!c.enabled,
    fields: [
      { label: 'Folder', value: clean(p.folderName ?? 'Not recorded') },
      { label: 'Created', value: date(p.createdAt) },
      { label: 'Modified', value: date(p.modifiedAt) },
      { label: 'Pinned', value: p.pinned ? 'Yes' : 'No' },
      {
        label: 'Body coverage',
        value:
          p.bodyStatus === 'ok'
            ? 'Decoded text'
            : p.bodyStatus === 'partial'
              ? 'Partial text; rich content may be missing'
              : p.bodyStatus,
      },
      { label: 'Source revision', value: String(record.revision) },
    ],
  };
}
