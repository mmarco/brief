import { createHash } from 'node:crypto';
import { z } from 'zod';
import { accountsInMode, getAccountMode } from '../accountMode';
import type { Db } from '../index';
import { heldThreadTarget, readHeldChatHistory, readHeldEmailHistory } from '../inbox/heldThreadHistory';
import { knowledgeAttachmentSourceSql } from '../source/sourceAttachments';
import { getSourceAccount } from '../source/sourceAccounts';
import { inspectContent, inspectionSummaries } from '../source/sourceInspection';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { knowledgeRevision } from './knowledgeStorage';
import { INBOX_FEED_SOURCES } from '../../shared/web/sourceInspection';
import type { HeldThreadSelection, ThreadChatWindow, ThreadEmailWindow } from '../../shared/web/askThreadReader';
import type {
  KnowledgeAttachmentKey,
  KnowledgeFileAction,
  KnowledgeFileDetail,
  KnowledgeFileKey,
  KnowledgeKey,
  KnowledgeListRequest,
  KnowledgePage,
  KnowledgeRow,
  KnowledgeSource,
  KnowledgeSourceKind,
} from '../../shared/web/knowledge';

const listSources = new Set<string>([...INBOX_FEED_SOURCES, 'apple-notes', 'obsidian', 'google-drive']);
type SourceNode = {
  kind: KnowledgeKey['kind'];
  itemId: string;
  attachmentId: string;
  source: KnowledgeSourceKind;
  accountId: string | null;
  accountLabel: string | null;
  timestamp: number | null;
  title: string;
  sender: string | null;
  detail: string | null;
  messageSubject: string | null;
  messageExcerpt: string | null;
  mime: string | null;
  sizeBytes: number | null;
  fileType: KnowledgeRow['fileType'];
  availability: KnowledgeRow['availability'];
  fingerprint: string | null;
  activation: 'retry' | 'fetch' | null;
  starred: number;
};

function visibleAccounts(db: Db): string | null {
  const accounts = accountsInMode(db);
  return accounts === null ? null : JSON.stringify([...accounts].sort());
}

function scope(db: Db): { generation: string; visible: string | null } {
  const visible = visibleAccounts(db);
  const connections = db
    .prepare('SELECT account_id,generation,phase,enabled FROM source_connections ORDER BY account_id')
    .all();
  const generation = createHash('sha256')
    .update(JSON.stringify([getAccountMode(db), visible, connections]))
    .digest('base64url');
  return { generation, visible };
}
export const knowledgeGeneration = (db: Db): string => scope(db).generation;

const recordsJoin = `JOIN source_records r ON r.id=m.record_id
 JOIN source_accounts sa ON sa.id=r.account_id JOIN source_connections c ON c.account_id=r.account_id`;
const addedFilesSql = `SELECT 'added' kind,id itemId,'' attachmentId,'added' source,NULL accountId,'On this device' accountLabel,
    added_at timestamp,name title,NULL sender,NULL detail,NULL messageSubject,NULL messageExcerpt,mime,bytes sizeBytes,'local' availability,
    digest fingerprint,NULL activation
    FROM knowledge_added_files WHERE state='ready'`;
function sourceSql(db: Db): string {
  const eligible = sourceEligibleSql('r', 'c', 'retrieval', db);
  const attachments = INBOX_FEED_SOURCES.map((s) => `${knowledgeAttachmentSourceSql(s)} AND ${eligible}`);
  const note = (table: string, source: string, folder: string) => `SELECT
    'note' kind,r.id itemId,'' attachmentId,r.kind source,r.account_id accountId,
    ${source === 'apple-notes' ? 'NULL' : 'coalesce(sa.label,sa.account_key)'} accountLabel,m.modified_at timestamp,
    coalesce(nullif(m.normalized_title,''),'Untitled note') title,NULL sender,${folder} detail,NULL messageSubject,NULL messageExcerpt,
    NULL mime,NULL sizeBytes,
    CASE WHEN m.normalized_status IN ('ok','partial','source-empty') THEN 'local' ELSE 'unavailable' END availability,
    NULL fingerprint,NULL activation
    FROM ${table} m ${recordsJoin} WHERE r.kind='${source}' AND ${eligible}`;
  const accessLost = "EXISTS(SELECT 1 FROM source_record_lifecycle l WHERE l.record_id=r.id AND l.state='access-lost')";
  const drive = `SELECT
    'drive' kind,r.id itemId,'' attachmentId,r.kind source,r.account_id accountId,
    coalesce(sa.label,sa.account_key) accountLabel,m.modified_at timestamp,m.title title,
    coalesce(nullif(json_extract(m.owner_names_json,'$[0]'),''),json_extract(m.owner_emails_json,'$[0]')) sender,
    json_extract(m.parent_names_json,'$[0]') detail,NULL messageSubject,NULL messageExcerpt,m.mime_type mime,m.size sizeBytes,
    CASE WHEN c.enabled=1 AND NOT ${accessLost} THEN 'online' ELSE 'unavailable' END availability,
    NULL fingerprint,NULL activation
    FROM google_drive_files m ${recordsJoin} WHERE r.kind='google-drive' AND (${eligible}
      OR (c.phase='idle' AND ${accessLost}))`;
  return [
    ...attachments,
    note(
      'apple_notes_notes',
      'apple-notes',
      `(SELECT name FROM apple_notes_folders f
    WHERE f.account_id=m.account_id AND f.folder_key=m.folder_key)`,
    ),
    note('obsidian_notes', 'obsidian', 'm.folder'),
    drive,
    addedFilesSql,
  ].join('\nUNION ALL\n');
}

const typeSql = `CASE
  WHEN kind='note' THEN 'note'
  WHEN lower(mime) LIKE 'image/%' THEN 'image'
  WHEN lower(mime) LIKE 'video/%' THEN 'video'
  WHEN lower(mime) LIKE 'audio/%' THEN 'audio'
  WHEN lower(title) GLOB '*.zip' OR lower(title) GLOB '*.tar' OR lower(title) GLOB '*.gz'
    OR lower(title) GLOB '*.7z' OR lower(title) GLOB '*.rar' THEN 'archive'
  WHEN kind='drive' OR (mime IS NOT NULL AND mime<>'application/octet-stream') OR lower(title) GLOB '*.pdf'
    THEN 'document'
  ELSE 'other' END`;

function rowKey(row: SourceNode): KnowledgeKey {
  if (row.kind === 'added') return { kind: 'added', id: row.itemId };
  if (row.kind === 'attachment') return { kind: 'attachment', recordId: row.itemId, attachmentId: row.attachmentId };
  return { kind: row.kind, recordId: row.itemId };
}
function attachmentHeading(row: SourceNode, filename: string): string {
  const text =
    row.messageSubject?.trim() || row.messageExcerpt?.replaceAll('\uFFFC', '').trim().split(/\r?\n/, 1)[0]?.trim();
  if (text) return text;
  if (!/^(?:attachment|image|photo|video|audio|file|document)(?:[._ -]?\d+)?(?:\.[^.]+)?$/i.test(filename))
    return filename;
  const type = {
    image: 'Photo',
    video: 'Video',
    audio: 'Audio',
    archive: 'Archive',
    document: 'Document',
    note: 'Note',
    other: 'File',
  }[row.fileType];
  return row.sender ? `${type} from ${row.sender}` : type;
}

function displayRow(row: SourceNode): KnowledgeRow {
  const title =
    row.kind === 'attachment' || row.kind === 'added'
      ? row.title.replaceAll('\\', '/').split('/').at(-1) || 'Attachment'
      : row.title;
  return {
    key: rowKey(row),
    ...(row.kind === 'attachment' ? { heading: attachmentHeading(row, title) } : {}),
    title,
    source: row.source,
    accountId: row.accountId,
    accountLabel: row.accountLabel,
    timestamp: row.timestamp,
    from: row.sender,
    detail: row.detail,
    fileType: row.fileType,
    availability: row.availability,
    sizeBytes: row.sizeBytes,
    starred: row.starred === 1,
  };
}

const visibleSql = '(@visible IS NULL OR accountId IS NULL OR accountId IN (SELECT value FROM json_each(@visible)))';
const cursorSchema = z
  .object({
    scope: z.string(),
    missing: z.number().int().min(0).max(1),
    value: z.union([z.number(), z.string()]),
    id: z.string(),
  })
  .strict();
type Cursor = z.infer<typeof cursorSchema>;
const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString('base64url');
function decodeCursor(cursor: string | undefined, stamp: string, sort: KnowledgeListRequest['sort']): Cursor | null {
  if (cursor === undefined) return null;
  try {
    const parsed = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (
      parsed.scope === stamp &&
      encodeCursor(parsed) === cursor &&
      typeof parsed.value === (sort === 'name' ? 'string' : 'number')
    )
      return parsed;
  } catch {
    // A cursor from another query or account mode can only restart the list.
  }
  throw new Error('invalid-cursor');
}

export function listKnowledge(db: Db, request: KnowledgeListRequest): KnowledgePage {
  return db.transaction(() => {
    const { generation, visible } = scope(db);
    const { view, sort, source, accountId, starred, fileType, from, since, until, availability } = request;
    const q = (request.q ?? '').trim();
    const limit = request.limit ?? 50;
    const stamp = createHash('sha256')
      .update(
        JSON.stringify([
          generation,
          knowledgeRevision(db),
          view,
          sort,
          source,
          accountId,
          starred,
          fileType,
          from,
          since,
          until,
          availability,
          q,
        ]),
      )
      .digest('base64url');
    const cursor = decodeCursor(request.cursor, stamp, sort);
    const metric = sort === 'name' ? 'lower(title)' : 'coalesce(timestamp,0)';
    const missing = sort === 'name' ? '0' : '(timestamp IS NULL)';
    const direction = sort === 'recent' ? 'DESC' : 'ASC';
    const compare = direction === 'DESC' ? '<' : '>';
    const terms = q
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => '"' + term.replaceAll('"', '""') + '"*')
      .join(' AND ');
    const params = {
      visible,
      source: source ?? null,
      accountId: accountId ?? null,
      view,
      starred: starred ? 1 : 0,
      fileType: fileType ?? null,
      from: from?.trim() || null,
      since: since ?? null,
      until: until ?? null,
      availability: availability ?? null,
      q,
      terms,
    };
    const base = `WITH items AS (${sourceSql(db)}), facts AS (
      SELECT *, ${typeSql} fileType, EXISTS(SELECT 1 FROM knowledge_stars ks
        WHERE ks.kind=items.kind AND ks.item_id=items.itemId AND ks.attachment_id=items.attachmentId) starred
      FROM items WHERE ${visibleSql}
    ), filtered AS (
      SELECT *, ${metric} sortValue, ${missing} missing, json_array(kind,itemId,attachmentId) stableId
      FROM facts
      WHERE (@view='all' OR (@view='notes' AND kind='note') OR (@view='attachments' AND kind='attachment')
          OR (@view='files' AND kind IN ('drive','added')))
        AND (@source IS NULL OR source=@source) AND (@accountId IS NULL OR accountId=@accountId)
        AND (@starred=0 OR starred=1) AND (@fileType IS NULL OR fileType=@fileType)
        AND (@from IS NULL OR instr(lower(sender),lower(@from))>0)
        AND (@since IS NULL OR timestamp>=@since) AND (@until IS NULL OR timestamp<@until)
        AND (@availability IS NULL OR availability=@availability)
        ${
          q
            ? `AND (instr(lower(title),lower(@q))>0
          OR (kind='attachment' AND (instr(lower(messageSubject),lower(@q))>0 OR instr(lower(messageExcerpt),lower(@q))>0))
          OR (kind IN ('note','drive') AND itemId IN (
          SELECT c.record_id FROM rag_fts
          JOIN rag_chunks c ON c.id=rag_fts.rowid JOIN rag_documents d ON d.record_id=c.record_id
          JOIN source_records rr ON rr.id=d.record_id AND rr.revision=d.revision
          WHERE rag_fts MATCH @terms AND d.kind IN ('obsidian','apple-notes','google-drive')
        )))`
            : ''
        }
    )`;
    const rows = db
      .prepare(
        `${base} SELECT * FROM filtered
      WHERE @cursorId IS NULL OR missing>@cursorMissing OR (missing=@cursorMissing AND
        (sortValue ${compare} @cursorValue OR (sortValue=@cursorValue AND stableId>@cursorId)))
      ORDER BY missing,sortValue ${direction},stableId LIMIT @take`,
      )
      .all({
        ...params,
        cursorId: cursor?.id ?? null,
        cursorMissing: cursor?.missing ?? null,
        cursorValue: cursor?.value ?? null,
        take: limit + 1,
      }) as Array<SourceNode & { missing: number; sortValue: string | number; stableId: string }>;
    const kept = rows.slice(0, limit);
    const last = kept.at(-1);
    const total = db.prepare(`${base} SELECT count(*) FROM filtered`).pluck().get(params) as number;
    return {
      rows: kept.map(displayRow),
      total,
      generation,
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ scope: stamp, missing: last.missing, value: last.sortValue, id: last.stableId })
          : null,
    };
  })();
}

export function knowledgeSources(db: Db): KnowledgeSource[] {
  const counts = db
    .prepare(
      `WITH items AS (${sourceSql(db)}) SELECT source,accountId,count(*) count
    FROM items WHERE ${visibleSql} GROUP BY source,accountId`,
    )
    .all({ visible: scope(db).visible }) as Array<{
    source: KnowledgeSourceKind;
    accountId: string | null;
    count: number;
  }>;
  const scopeAccounts = accountsInMode(db);
  const byAccount = new Map(counts.map((c) => [c.accountId, c.count]));
  const result: KnowledgeSource[] = inspectionSummaries(db)
    .filter((s) => listSources.has(s.source) && s.accountId && (scopeAccounts?.has(s.accountId) ?? true))
    .map((s) => ({
      source: s.source,
      accountId: s.accountId,
      label:
        s.source === 'apple-notes' && s.accountId
          ? getSourceAccount(db, s.accountId).label?.trim() || 'Apple Notes'
          : s.label,
      count: byAccount.get(s.accountId) ?? 0,
      status: s.linkLost
        ? 'Reconnect needed'
        : !s.enabled
          ? 'Disconnected'
          : s.phase === 'idle'
            ? 'Connected'
            : s.phase,
      checkedAt: s.lastSuccess,
    }));
  result.push({
    source: 'added',
    accountId: null,
    label: 'Added to Brief',
    count: byAccount.get(null) ?? 0,
    status: null,
    checkedAt: null,
  });
  return result;
}

export function knowledgeItem(db: Db, key: KnowledgeKey): SourceNode | null {
  const itemId = key.kind === 'added' ? key.id : key.recordId;
  const attachmentId = key.kind === 'attachment' ? key.attachmentId : '';
  const source =
    key.kind === 'attachment' ? db.prepare('SELECT kind FROM source_records WHERE id=?').pluck().get(itemId) : null;
  const inboxSource = INBOX_FEED_SOURCES.find((s) => s === source);
  if (key.kind === 'attachment' && !inboxSource) return null;
  const sql = inboxSource
    ? `${knowledgeAttachmentSourceSql(inboxSource)} AND a.id=@attachmentId AND r.id=@itemId
       AND ${sourceEligibleSql('r', 'c', 'retrieval', db)}`
    : key.kind === 'added'
      ? addedFilesSql
      : sourceSql(db);
  return (
    (db
      .prepare(
        `WITH items AS (${sql}) SELECT *, ${typeSql} fileType,0 starred
    FROM items WHERE ${visibleSql} AND kind=@kind AND itemId=@itemId AND attachmentId=@attachmentId`,
      )
      .get({ visible: visibleAccounts(db), kind: key.kind, itemId, attachmentId }) as SourceNode | undefined) ?? null
  );
}

export function inspectKnowledge(db: Db, key: KnowledgeKey) {
  if ((key.kind !== 'note' && key.kind !== 'drive') || !knowledgeItem(db, key)) return null;
  return inspectContent(db, key.recordId);
}

export function knowledgeOriginVersion(db: Db, key: KnowledgeKey): string | null {
  const item = knowledgeItem(db, key);
  if (!item) return null;
  if (key.kind === 'added') return item.fingerprint;
  const record = db
    .prepare(
      `SELECT r.revision,l.state,l.epoch FROM source_records r
    LEFT JOIN source_record_lifecycle l ON l.record_id=r.id WHERE r.id=?`,
    )
    .get(key.recordId);
  return JSON.stringify([record, item.fingerprint]);
}

function filePreviewStatus(state: string, enabled: boolean, error: string | null): string | null {
  if (state === 'pending' || state === 'downloading' || state === 'copying') return null;
  if (!enabled) return 'Reconnect the source to acquire this file.';
  if (error === 'whatsapp-media-over-limit') return 'This file exceeds the WhatsApp download limit.';
  if (error === 'whatsapp-media-not-on-phone') return 'WhatsApp no longer has this file on the phone.';
  if (state === 'cancelled') return 'The download was canceled.';
  if (state === 'failed') return 'Brief could not acquire this file.';
  if (state === 'on-demand' || state === 'not-downloaded') return 'This file needs a local copy.';
  return 'A local copy is unavailable.';
}

/** Project only one scoped item. Source details supply existing file states and message facts. */
export function inspectKnowledgeFile(db: Db, key: KnowledgeFileKey): KnowledgeFileDetail | null {
  const item = knowledgeItem(db, key);
  if (!item) return null;
  const originVersion = knowledgeOriginVersion(db, key);
  if (originVersion === null) return null;
  const row = displayRow(item);
  const version = createHash('sha256').update(originVersion).digest('base64url');
  const origin = key.kind === 'attachment' ? inspectContent(db, key.recordId, { includeRetainedSlack: true }) : null;
  const file =
    key.kind === 'attachment' && origin?.source !== 'google-calendar' && origin && 'attachments' in origin
      ? origin.attachments.find((entry) => entry.id === key.attachmentId)
      : null;
  if (key.kind === 'attachment' && (!origin || !file)) return null;
  const state = file?.state ?? 'ready';
  const local = state === 'ready' || state === 'downloaded' || state === 'copied';
  const active = state === 'pending' || state === 'downloading' || state === 'copying';
  const mime = (file?.mimeType || item.mime)?.split(';')[0]?.trim().toLowerCase() ?? null;
  const pdf =
    local &&
    (mime === 'application/pdf' ||
      ((!mime || mime === 'application/octet-stream') && row.title.toLowerCase().endsWith('.pdf')));
  const actions: KnowledgeFileAction[] = [];
  if (pdf) actions.push('open-pdf');
  if (local) actions.push('reveal', 'save');
  if (item.activation) actions.push(item.activation === 'fetch' ? 'download' : 'retry');
  if (active) actions.push('cancel');
  if (key.kind === 'added') actions.push('remove');
  if (file?.bytes !== null && file?.bytes !== undefined && local) row.sizeBytes = file.bytes;
  return {
    row,
    mime,
    state,
    pdf,
    actions,
    version,
    reason: local
      ? pdf
        ? null
        : 'An embedded preview is unavailable for this file type.'
      : filePreviewStatus(state, !!origin?.enabled, file?.error ?? null),
    progress:
      active && file?.bytes !== null && file?.bytes !== undefined ? { completed: file.bytes, total: file.size } : null,
    origin: origin
      ? {
          subject: item.messageSubject ?? '',
          excerpt: item.messageExcerpt?.replaceAll('\uFFFC', '').trim() || null,
          sender: row.from,
          accountLabel: row.accountLabel,
          timestamp: row.timestamp,
        }
      : null,
  };
}

export function resolveKnowledgeAttachment(db: Db, key: KnowledgeAttachmentKey) {
  if (!knowledgeItem(db, key)) return null;
  return heldThreadTarget(db, key.recordId, key.recordId);
}
function threadFor(db: Db, key: KnowledgeAttachmentKey, selection: HeldThreadSelection) {
  if (!knowledgeItem(db, key)) throw new Error('knowledge-origin-unavailable');
  const target = heldThreadTarget(db, key.recordId, selection.recordId);
  if (!target) throw new Error('knowledge-origin-unavailable');
  return target;
}
export function knowledgeChatHistory(
  db: Db,
  key: KnowledgeAttachmentKey,
  selection: HeldThreadSelection,
  window: ThreadChatWindow,
) {
  return readHeldChatHistory(db, threadFor(db, key, selection), window);
}
export function knowledgeEmailHistory(
  db: Db,
  key: KnowledgeAttachmentKey,
  selection: HeldThreadSelection,
  window: ThreadEmailWindow,
) {
  return readHeldEmailHistory(db, threadFor(db, key, selection), window);
}
export function knowledgeAttachmentDetail(db: Db, key: KnowledgeAttachmentKey, recordId: string) {
  if (!knowledgeItem(db, key)) return null;
  if (key.recordId !== recordId && !heldThreadTarget(db, key.recordId, recordId)) return null;
  return inspectContent(db, recordId, { includeRetainedSlack: key.recordId === recordId });
}
