/** Typed, metadata-only Content reader for Google Drive. */
import { isContentBrowsable } from '../source/sourceLifecycle';
import type { Db } from '../index';
import type {
  GoogleDriveDetail,
  InspectionItem,
  InspectionListRequest,
  InspectionPage,
  InspectionSummary,
} from '../../shared/web/sourceInspection';
import { MAX_LIMIT, decodeCursor, encodeCursor } from '../_cursor';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { currentRecordSql, getSourceRecord } from '../source/sourceRecords';
import { googleDriveAccounts } from './googleDriveAccounts';
import { requireSource } from '../../source/contract';
import {
  cleanText as clean,
  cleanTextOrNull,
  pageOf,
  listableAccount,
  emptyPage,
  MIN_TIMESTAMP,
} from '../source/inspectionHelpers';
import { safeGoogleFileUrl } from '../../source/googleDriveUrl';
import { driveParentNames } from './googleDriveRepository';

interface Row {
  record_id: string;
  account_id: string;
  file_id: string;
  normalized_title: string | null;
  normalized_preview: string;
  timestamp: number | null;
  context: 'personal' | 'work' | 'ambiguous';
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
  normalized_status: 'not-downloaded';
}
const strings = (json: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').map(clean) : [];
  } catch {
    return [];
  }
};

export function googleDriveSummaries(db: Db): InspectionSummary[] {
  const accounts = googleDriveAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'google-drive',
        accountId: null,
        label: 'Google Drive',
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
  return accounts.map((account) => {
    const connection = getSourceConnection(db, account.id);
    const hidden = phaseHidden(connection.phase);
    const count = hidden
      ? 0
      : // Current files only: Drive's deletion keeps its retained metadata row (currentRecordSql).
        (
          db
            .prepare(
              `SELECT count(*) n FROM google_drive_files f WHERE f.account_id=? AND ${currentRecordSql('f', '?', 'active')}`,
            )
            .get(account.id, account.id) as { n: number }
        ).n;
    const state = db
      .prepare('SELECT last_success_at,last_error FROM google_drive_account_state WHERE account_id=?')
      .get(account.id) as { last_success_at: number | null; last_error: string | null } | undefined;
    return {
      source: 'google-drive',
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      count,
      enabled: !!connection.enabled,
      phase: hidden
        ? 'cleanup-pending'
        : !connection.enabled
          ? 'retained'
          : state?.last_error
            ? 'interrupted'
            : state?.last_success_at
              ? 'complete'
              : 'importing',
      lastSuccess: state?.last_success_at ?? null,
      lowerBound: null,
      pendingBodies: 0,
      pendingAttachments: 0,
      failedAttachments: 0,
    };
  });
}

export function listGoogleDriveContent(db: Db, request: InspectionListRequest): InspectionPage {
  requireSource(request.source === 'google-drive', 'invalid-inspection-source');
  requireSource(Number.isInteger(request.limit) && request.limit > 0 && request.limit <= MAX_LIMIT, 'invalid-limit');
  const accountId = listableAccount(db, request, 'google-drive');
  if (accountId === null) return emptyPage();
  const cursor = request.cursor === undefined ? null : decodeCursor(request.cursor);
  if (cursor)
    requireSource(
      encodeCursor(cursor.timestamp, cursor.id) === request.cursor && Number.isSafeInteger(cursor.timestamp),
      'invalid-cursor',
    );
  const rows = db
    .prepare(
      `SELECT record_id,account_id,file_id,normalized_title,normalized_preview,timestamp,context,mime_type,description,
  owner_names_json,owner_emails_json,parent_names_json,created_at,modified_at,size,web_view_link,provider_revision,normalized_status
  FROM google_drive_files f WHERE f.account_id=? AND ${currentRecordSql('f', '?', 'retrieval')} ${cursor ? `AND (coalesce(timestamp,${MIN_TIMESTAMP})<? OR (coalesce(timestamp,${MIN_TIMESTAMP})=? AND record_id<?))` : ''}
  ORDER BY coalesce(timestamp,${MIN_TIMESTAMP}) DESC,record_id DESC LIMIT ?`,
    )
    .all(
      accountId,
      accountId,
      ...(cursor ? [cursor.timestamp, cursor.timestamp, cursor.id] : []),
      request.limit + 1,
    ) as Row[];
  const { items, nextCursor } = pageOf(rows, request.limit, (r) =>
    encodeCursor(r.timestamp ?? MIN_TIMESTAMP, r.record_id),
  );
  return {
    rows: items.map((r): InspectionItem => ({
      id: r.record_id,
      source: 'google-drive',
      accountId,
      title: cleanTextOrNull(r.normalized_title),
      preview: clean(r.normalized_preview),
      timestamp: r.timestamp,
      context: r.context,
    })),
    nextCursor,
  };
}

export function inspectGoogleDrive(db: Db, id: string): GoogleDriveDetail | null {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.kind !== 'google-drive' ||
    !isContentBrowsable(db, record) ||
    phaseHidden(getSourceConnection(db, record.account_id).phase)
  )
    return null;
  const account = getSourceAccount(db, record.account_id);
  const r = db.prepare('SELECT * FROM google_drive_files WHERE record_id=? AND account_id=?').get(id, account.id) as
    Row | undefined;
  requireSource(r, 'source-registry-inconsistent');
  return {
    id,
    source: 'google-drive',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    title: cleanTextOrNull(r.normalized_title),
    preview: clean(r.normalized_preview),
    timestamp: r.timestamp,
    context: r.context,
    bodyMd: null,
    // The Drive payload contract accepts only a `text` body (src/source/payloads/google-drive.ts).
    bodyFormat: 'text',
    bodyStatus: 'not-downloaded',
    enabled: !!getSourceConnection(db, account.id).enabled,
    fileId: r.file_id,
    mimeType: clean(r.mime_type),
    description: cleanTextOrNull(r.description),
    ownerNames: strings(r.owner_names_json),
    ownerEmails: strings(r.owner_emails_json),
    parentNames: driveParentNames(db, account.id, strings(r.parent_ids_json)).map(clean),
    createdAt: r.created_at,
    modifiedAt: r.modified_at,
    size: r.size,
    webViewLink: safeGoogleFileUrl(r.web_view_link ?? undefined, r.file_id),
    providerRevision: cleanTextOrNull(r.provider_revision),
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Google file ID', value: clean(r.file_id) },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'MIME type', value: clean(r.mime_type) },
      { label: 'File bytes', value: 'Not imported into Brief' },
    ],
  };
}
