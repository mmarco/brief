/**
 * Content's direct reads of Obsidian notes (add-obsidian-source), from the
 * obsidian_* tables only, independent of search and embeddings: one entry per
 * vault, notes newest note date first then newest modification, honest
 * coverage, and a detail with its links grouped and a map for the live reader.
 */
import type { Db } from '../index';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { decodeCursor, encodeCursor, MalformedCursorError } from '../_cursor';
import { requireSource, type ObsidianProperty } from '../../source/contract';
import { cleanText as clean, cleanTextOrNull, pageOf, listableAccount, emptyPage } from '../source/inspectionHelpers';
import { obsidianAccountState, obsidianNoteLinks } from './obsidian';
import type {
  InspectionSummary,
  InspectionListRequest,
  InspectionPage,
  InspectionDetail,
  InspectionItem,
  ObsidianDetail,
} from '../../shared/web/sourceInspection';

interface VaultRow {
  id: string;
  name: string | null;
  account_key: string;
}
function vaults(db: Db): VaultRow[] {
  return db
    .prepare(
      `SELECT s.id,v.name,s.account_key FROM source_accounts s LEFT JOIN obsidian_vaults v ON v.account_id=s.id
    WHERE s.source='obsidian' ORDER BY coalesce(v.name,s.account_key),s.id`,
    )
    .all() as VaultRow[];
}
const vaultLabel = (v: { name: string | null; account_key: string }): string =>
  clean(
    v.name ??
      v.account_key
        .replace(/^obsidian:/, '')
        .split('/')
        .pop() ??
      'Obsidian',
  );

export function obsidianSummaries(db: Db): InspectionSummary[] {
  const accounts = vaults(db);
  if (!accounts.length)
    return [
      {
        source: 'obsidian',
        accountId: null,
        label: 'Obsidian',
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
  return accounts.map((v) => {
    const c = getSourceConnection(db, v.id);
    const counts = db
      .prepare(
        `SELECT count(*) stored,
        coalesce(sum(n.removed_reason='missing'),0) removed, coalesce(sum(n.removed_reason='excluded'),0) excludedStored,
        coalesce(sum(n.normalized_status='not-downloaded'),0) notDownloaded, coalesce(sum(n.normalized_status='failed'),0) failed
      FROM obsidian_notes n JOIN source_records r ON r.id=n.record_id WHERE n.account_id=? AND r.state='live'`,
      )
      .get(v.id) as { stored: number; removed: number; excludedStored: number; notDownloaded: number; failed: number };
    const excludedUnread = db
      .prepare(
        "SELECT count(*) FROM obsidian_files WHERE account_id=? AND kind='note' AND excluded=1 AND record_id IS NULL",
      )
      .pluck()
      .get(v.id) as number;
    const state = obsidianAccountState(db, v.id);
    const hidden = phaseHidden(c.phase);
    return {
      source: 'obsidian',
      accountId: v.id,
      label: vaultLabel(v),
      count: hidden ? 0 : counts.stored,
      pendingBodies: counts.notDownloaded + counts.failed,
      pendingAttachments: 0,
      failedAttachments: 0,
      enabled: !!c.enabled,
      phase: hidden ? 'cleanup-pending' : state?.last_walk_at ? 'complete' : c.enabled ? 'importing' : 'not-imported',
      lastSuccess: state?.last_walk_at ?? null,
      lowerBound: null,
      removedCount: counts.removed,
      excludedCount: counts.excludedStored + excludedUnread,
      invalidExclusions: state ? (JSON.parse(state.invalid_exclusions_json) as string[]).map(clean) : [],
      notDownloadedCount: counts.notDownloaded,
      failedCount: counts.failed,
      vaultAccess: state?.access_state ?? 'connected',
    };
  });
}

/**
 * The shared cursor is `${timestamp}|${id}`; a note's id part carries its
 * modification time too (`${modified}|${recordId}`), since many notes share
 * a date. It round-trips through the shared cursor check unchanged.
 */
const MIN = -1;
function noteCursor(row: { timestamp: number; modified: number | null; id: string }): string {
  return encodeCursor(row.timestamp, `${row.modified ?? MIN}|${row.id}`);
}
function decodeNoteCursor(cursor: string): { timestamp: number; modified: number; id: string } {
  const c = decodeCursor(cursor);
  const sep = c.id.indexOf('|');
  const modified = Number.parseInt(c.id.slice(0, sep), 10);
  if (sep <= 0 || !Number.isSafeInteger(modified)) throw new MalformedCursorError(cursor);
  return { timestamp: c.timestamp, modified, id: c.id.slice(sep + 1) };
}

export function listObsidianContent(db: Db, r: InspectionListRequest): InspectionPage {
  const accountId = listableAccount(db, r, 'obsidian');
  if (accountId === null) return emptyPage();
  const cursor = r.cursor ? decodeNoteCursor(r.cursor) : null;
  const rows = db
    .prepare(
      `SELECT n.record_id id,n.normalized_title title,n.normalized_preview preview,n.timestamp,n.context,
      coalesce(n.modified_at,${MIN}) modified,n.removed_at IS NOT NULL removed
    FROM obsidian_notes n JOIN source_records sr ON sr.id=n.record_id
    WHERE n.account_id=? AND sr.state='live'
    ${cursor ? `AND (n.timestamp<? OR (n.timestamp=? AND (coalesce(n.modified_at,${MIN})<? OR (coalesce(n.modified_at,${MIN})=? AND n.record_id<?))))` : ''}
    ORDER BY n.timestamp DESC,coalesce(n.modified_at,${MIN}) DESC,n.record_id DESC LIMIT ?`,
    )
    .all(
      accountId,
      ...(cursor ? [cursor.timestamp, cursor.timestamp, cursor.modified, cursor.modified, cursor.id] : []),
      r.limit + 1,
    ) as Array<
    Omit<InspectionItem, 'source' | 'accountId' | 'removed'> & { timestamp: number; modified: number; removed: number }
  >;
  const { items, nextCursor } = pageOf(rows, r.limit, noteCursor);
  return {
    rows: items.map(({ removed, modified: _modified, ...x }) => ({
      ...x,
      source: 'obsidian',
      accountId,
      title: cleanTextOrNull(x.title),
      preview: clean(x.preview),
      ...(removed ? { removed: true } : {}),
    })),
    nextCursor,
  };
}

export function inspectObsidian(db: Db, id: string): InspectionDetail | null {
  const record = getSourceRecord(db, id);
  if (!record || record.kind !== 'obsidian' || record.state !== 'live') return null;
  const c = getSourceConnection(db, record.account_id);
  if (phaseHidden(c.phase)) return null;
  const n = db
    .prepare(
      `SELECT timestamp,context,normalized_title title,normalized_preview preview,normalized_body bodyMd,body_format bodyFormat,normalized_status bodyStatus,
    folder,note_date noteDate,date_source dateSource,created_at createdAt,modified_at modifiedAt,properties_json,properties_state propertiesState,
    removed_at removedAt,removed_reason removedReason FROM obsidian_notes WHERE record_id=?`,
    )
    .get(id) as
    | (Pick<
        ObsidianDetail,
        | 'timestamp'
        | 'context'
        | 'title'
        | 'preview'
        | 'bodyMd'
        | 'bodyFormat'
        | 'bodyStatus'
        | 'folder'
        | 'noteDate'
        | 'dateSource'
        | 'createdAt'
        | 'modifiedAt'
        | 'propertiesState'
      > & { properties_json: string; removedAt: number | null; removedReason: 'missing' | 'excluded' | null })
    | undefined;
  requireSource(n, 'source-registry-inconsistent');
  const account = getSourceAccount(db, record.account_id);
  const vault = db.prepare('SELECT name FROM obsidian_vaults WHERE account_id=?').get(record.account_id) as
    { name: string } | undefined;
  const tags = (
    db.prepare('SELECT tag FROM obsidian_note_tags WHERE record_id=? ORDER BY ordinal').all(id) as Array<{
      tag: string;
    }>
  ).map((t) => clean(t.tag));
  const properties = (JSON.parse(n.properties_json) as ObsidianProperty[]).map((p) => ({
    name: clean(p.name),
    type: p.type,
    value: p.value,
  }));
  const links = obsidianNoteLinks(db, id).map((l) => ({
    ...l,
    target: clean(l.target),
    display: l.display === null ? null : clean(l.display),
    note: l.note ? { recordId: l.note.recordId, title: clean(l.note.title) } : null,
    file: l.file === null ? null : clean(l.file.slice(l.file.lastIndexOf('/') + 1)),
  }));
  // The grammar numbers body wikilinks and embeds in document order, as they are stored.
  const bodyLinks = links
    .filter((l) => l.origin === 'body')
    .flatMap((l, index) => (l.note ? [{ index, recordId: l.note.recordId, title: l.note.title }] : []));
  const date = (ms: number | null): string => (ms === null ? 'Not recorded' : new Date(ms).toISOString());
  const access = obsidianAccountState(db, record.account_id)?.access_state ?? 'connected';
  const openReason: ObsidianDetail['openInObsidian']['reason'] =
    n.removedAt !== null ? 'removed' : access !== 'connected' ? 'vault-unavailable' : null;
  return {
    id,
    source: 'obsidian',
    accountId: account.id,
    accountLabel: vaultLabel({ name: vault?.name ?? null, account_key: account.account_key }),
    title: cleanTextOrNull(n.title),
    preview: clean(n.preview),
    timestamp: n.timestamp,
    context: n.context,
    bodyMd: n.bodyMd,
    bodyFormat: n.bodyFormat,
    bodyStatus: n.bodyStatus,
    enabled: !!c.enabled,
    folder: clean(n.folder),
    noteDate: n.noteDate,
    dateSource: n.dateSource,
    createdAt: n.createdAt,
    modifiedAt: n.modifiedAt,
    tags,
    properties,
    propertiesState: n.propertiesState,
    removed: n.removedAt === null || n.removedReason === null ? null : { at: n.removedAt, reason: n.removedReason },
    links,
    bodyLinks,
    openInObsidian: { available: openReason === null, reason: openReason },
    fields: [
      { label: 'Created', value: date(n.createdAt) },
      { label: 'Modified', value: date(n.modifiedAt) },
      { label: 'Stored ID', value: record.id },
      { label: 'Source revision', value: String(record.revision) },
    ],
  };
}
