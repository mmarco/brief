import { createHash } from 'node:crypto';
import { z } from 'zod';
import { accountsInMode, getAccountMode } from '../accountMode';
import type { Db } from '../index';
import { heldThreadTarget, readHeldChatHistory, readHeldEmailHistory } from '../inbox/heldThreadHistory';
import { allowedByAttention, fileAttentionParams } from '../fileIndex/attention';
import { isStoredFileSource, knowledgeAttachmentSourceSql } from '../source/sourceAttachments';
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
  KnowledgeGroup,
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
  matchedPage?: number;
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
    digest fingerprint,NULL activation,NULL contentDigest
    FROM knowledge_added_files WHERE state='ready'`;
function sourceSql(db: Db): string {
  const eligible = sourceEligibleSql('r', 'c', 'retrieval', db);
  const attachments = INBOX_FEED_SOURCES.filter(isStoredFileSource).map(
    (s) => `${knowledgeAttachmentSourceSql(s)} AND ${eligible}`,
  );
  const note = (table: string, source: string, folder: string) => `SELECT
    'note' kind,r.id itemId,'' attachmentId,r.kind source,r.account_id accountId,
    ${source === 'apple-notes' ? 'NULL' : 'coalesce(sa.label,sa.account_key)'} accountLabel,m.modified_at timestamp,
    coalesce(nullif(m.normalized_title,''),'Untitled note') title,NULL sender,${folder} detail,NULL messageSubject,NULL messageExcerpt,
    NULL mime,NULL sizeBytes,
    CASE WHEN m.normalized_status IN ('ok','partial','source-empty') THEN 'local' ELSE 'unavailable' END availability,
    NULL fingerprint,NULL activation,NULL contentDigest
    FROM ${table} m ${recordsJoin} WHERE r.kind='${source}' AND ${eligible}`;
  const accessLost = "EXISTS(SELECT 1 FROM source_record_lifecycle l WHERE l.record_id=r.id AND l.state='access-lost')";
  const drive = `SELECT
    'drive' kind,r.id itemId,'' attachmentId,r.kind source,r.account_id accountId,
    coalesce(sa.label,sa.account_key) accountLabel,m.modified_at timestamp,m.title title,
    coalesce(nullif(json_extract(m.owner_names_json,'$[0]'),''),json_extract(m.owner_emails_json,'$[0]')) sender,
    json_extract(m.parent_names_json,'$[0]') detail,NULL messageSubject,NULL messageExcerpt,m.mime_type mime,m.size sizeBytes,
    CASE WHEN c.enabled=1 AND NOT ${accessLost} THEN 'online' ELSE 'unavailable' END availability,
    NULL fingerprint,NULL activation,NULL contentDigest
    FROM google_drive_files m ${recordsJoin} WHERE r.kind='google-drive' AND (${eligible}
      OR (c.phase='idle' AND ${accessLost}))`;
  const teams = `SELECT 'attachment' kind,r.id itemId,json_extract(f.value,'$.id') attachmentId,
    r.kind source,r.account_id accountId,coalesce(sa.label,sa.account_key) accountLabel,
    m.timestamp timestamp,json_extract(f.value,'$.name') title,
    json_extract(m.payload,'$.message.author') sender,tc.name detail,NULL messageSubject,
    substr(m.normalized_body,1,800) messageExcerpt,NULL mime,NULL sizeBytes,'online' availability,
    NULL fingerprint,NULL activation,NULL contentDigest
    FROM teams_messages m JOIN source_records r ON r.id=m.record_id
    JOIN source_accounts sa ON sa.id=r.account_id JOIN source_connections c ON c.account_id=r.account_id
    JOIN teams_conversations tc ON tc.account_id=m.account_id AND tc.conversation=m.conversation
    JOIN json_each(m.payload,'$.message.files') f
    WHERE r.kind='teams' AND tc.accessible=1 AND m.payload IS NOT NULL AND ${eligible}
      AND json_type(f.value,'$.id')='text' AND json_type(f.value,'$.name')='text'`;
  return [
    ...attachments,
    teams,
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
    ...(row.matchedPage ? { matchedPage: row.matchedPage } : {}),
    availability: row.availability,
    sizeBytes: row.sizeBytes,
    starred: row.starred === 1,
  };
}

const visibleSql = '(@visible IS NULL OR accountId IS NULL OR accountId IN (SELECT value FROM json_each(@visible)))';
const nativeThreadSql = `CASE source
  WHEN 'gmail' THEN (SELECT thread_id FROM gmail_messages WHERE record_id=itemId)
  WHEN 'apple-mail' THEN (SELECT thread_id FROM apple_mail_messages WHERE record_id=itemId)
  WHEN 'outlook-mail' THEN (SELECT thread_id FROM outlook_mail_messages WHERE record_id=itemId)
  WHEN 'imessage' THEN (SELECT chat_guid FROM imessage_messages WHERE record_id=itemId)
  WHEN 'whatsapp' THEN (SELECT chat_jid FROM whatsapp_messages WHERE record_id=itemId)
  WHEN 'slack' THEN (SELECT conversation_id FROM slack_messages WHERE record_id=itemId)
  WHEN 'teams' THEN (SELECT conversation FROM teams_messages WHERE record_id=itemId)
  END`;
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
      typeof parsed.value === (['recent', 'oldest', 'date', 'size'].includes(sort) ? 'number' : 'string')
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
    const direction = request.sortDirection?.toUpperCase() ?? (sort === 'recent' ? 'DESC' : 'ASC');
    const metric = {
      recent: 'coalesce(timestamp,0)',
      oldest: 'coalesce(timestamp,0)',
      date: 'coalesce(timestamp,0)',
      name: 'lower(title)',
      sender: "lower(coalesce(sender,''))",
      conversation: "lower(coalesce(detail,messageSubject,''))",
      source: 'lower(source)',
      size: 'coalesce(sizeBytes,0)',
      availability: 'lower(availability)',
    }[sort];
    const missing = ['recent', 'oldest', 'date'].includes(sort)
      ? '(timestamp IS NULL)'
      : sort === 'size'
        ? '(sizeBytes IS NULL)'
        : '0';
    const q = (request.q ?? '').trim();
    const limit = request.limit ?? 50;
    const stamp = createHash('sha256')
      .update(
        JSON.stringify([
          generation,
          knowledgeRevision(db),
          view,
          sort,
          direction,
          request.layout,
          request.groupKey,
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
    const compare = direction === 'DESC' ? '<' : '>';
    const terms = q
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => '"' + term.replaceAll('"', '""') + '"*')
      .join(' AND ');
    const inbox = request.layout === 'inbox' && (view === 'attachments' || view === 'all');
    const groupSql = inbox
      ? "CASE WHEN kind='attachment' THEN json_array(source,accountId,itemId) END"
      : request.layout === 'conversations' || request.groupKey
        ? `CASE WHEN kind='attachment' THEN json_array(source,accountId,coalesce(${nativeThreadSql},itemId))
          ELSE json_array('without-message') END`
        : 'NULL';
    const params = {
      visible,
      ...(q ? fileAttentionParams(db) : {}),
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
      SELECT *, ${typeSql} fileType, ${
        q
          ? `(SELECT min(p.page) FROM file_index_fts JOIN file_index_chunks fc ON fc.id=file_index_fts.rowid
       JOIN file_index_pages p ON p.id=fc.page_id JOIN file_index_files f ON f.id=p.file_id
       WHERE file_index_fts MATCH @terms AND ${allowedByAttention(db)} AND ((items.kind='added' AND f.added_id=items.itemId AND f.digest=items.fingerprint)
       OR (items.kind='attachment' AND f.record_id=items.itemId AND f.attachment_id=items.attachmentId
         AND f.digest=items.contentDigest AND EXISTS(SELECT 1 FROM source_records r JOIN source_connections sc ON sc.account_id=r.account_id AND sc.generation=f.generation AND sc.enabled=1 AND sc.phase='idle' WHERE r.id=f.record_id AND r.revision=f.record_revision))))`
          : 'NULL'
      } matchedPage,
       EXISTS(SELECT 1 FROM knowledge_stars ks
        WHERE ks.kind=items.kind AND ks.item_id=items.itemId AND ks.attachment_id=items.attachmentId) starred
      FROM items WHERE ${visibleSql}
    ), filtered AS (
      SELECT *, ${metric} sortValue, ${missing} missing, json_array(kind,itemId,attachmentId) stableId,
        ${groupSql} groupKey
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
            ? `AND (matchedPage IS NOT NULL OR instr(lower(title),lower(@q))>0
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
    const selected = request.selectedKey
      ? (db.prepare(`${base} SELECT * FROM filtered WHERE stableId=@selectedId LIMIT 1`).get({
          ...params,
          selectedId: JSON.stringify(
            request.selectedKey.kind === 'added'
              ? ['added', request.selectedKey.id, '']
              : [
                  request.selectedKey.kind,
                  request.selectedKey.recordId,
                  request.selectedKey.kind === 'attachment' ? request.selectedKey.attachmentId : '',
                ],
          ),
        }) as SourceNode | undefined)
      : undefined;
    const total = db.prepare(`${base} SELECT count(*) FROM filtered`).pluck().get(params) as number;
    if (request.layout === 'conversations' && !request.groupKey) {
      const grouped = db
        .prepare(
          `${base}, grouped AS (SELECT groupKey key, max(CASE WHEN kind='attachment' THEN coalesce(detail,messageSubject,sender,title) ELSE 'Without a message' END) label,
        max(CASE WHEN kind='attachment' THEN source END) source,
        max(CASE WHEN kind='attachment' THEN accountId END) accountId,
        max(CASE WHEN kind='attachment' THEN accountLabel END) accountLabel,
        count(*) count, min(missing) missing,
        coalesce(${direction === 'DESC' ? 'max' : 'min'}(sortValue) FILTER (WHERE missing=0),0) sortValue
        FROM filtered GROUP BY groupKey)
        SELECT * FROM grouped WHERE @cursorId IS NULL OR missing>@cursorMissing OR
          (missing=@cursorMissing AND (sortValue ${compare} @cursorValue OR (sortValue=@cursorValue AND key>@cursorId)))
        ORDER BY missing,sortValue ${direction},key LIMIT @take`,
        )
        .all({
          ...params,
          cursorId: cursor?.id ?? null,
          cursorMissing: cursor?.missing ?? null,
          cursorValue: cursor?.value ?? null,
          take: limit + 1,
        }) as Array<KnowledgeGroup & { missing: number; sortValue: number | string }>;
      const kept = grouped.slice(0, limit);
      const last = kept.at(-1);
      return {
        rows: [],
        total,
        generation,
        groups: kept,
        selected: selected ? displayRow(selected) : null,
        nextCursor:
          grouped.length > limit && last
            ? encodeCursor({ scope: stamp, missing: last.missing, value: last.sortValue, id: last.key })
            : null,
      };
    }
    const childTotal = request.groupKey
      ? (db
          .prepare(`${base} SELECT count(*) FROM filtered WHERE groupKey=@groupKey`)
          .pluck()
          .get({ ...params, groupKey: request.groupKey }) as number)
      : null;
    if (childTotal === 0) throw new Error('invalid-group');
    // Rank before the cursor so a later file cannot repeat its parent on another page.
    const order = `missing,sortValue ${direction},stableId`;
    const groupMessages = inbox && !request.groupKey;
    const inboxSql = inbox
      ? `, copies AS (
      SELECT contentDigest,count(DISTINCT itemId)-1 otherMessages FROM filtered
      WHERE contentDigest IS NOT NULL GROUP BY contentDigest HAVING count(DISTINCT itemId)>1
    ), matches AS (
      SELECT filtered.*, copies.otherMessages ${
        groupMessages
          ? `,
        row_number() OVER messageFiles position,
        count(*) OVER (messageFiles ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) fileCount,
        json_group_array(attachmentId) FILTER(WHERE availability='local' AND fileType='image')
          OVER (messageFiles ROWS BETWEEN CURRENT ROW AND 2 FOLLOWING) thumbnailIds`
          : ''
      }
      FROM filtered LEFT JOIN copies USING(contentDigest)
      ${groupMessages ? `WINDOW messageFiles AS (PARTITION BY coalesce(groupKey,stableId) ORDER BY ${order})` : ''}
    )`
      : '';
    const rows = db
      .prepare(
        `${base}${inboxSql} SELECT * FROM ${inbox ? 'matches' : 'filtered'}
      WHERE ${groupMessages ? 'position=1 AND ' : ''} (@groupKey IS NULL OR groupKey=@groupKey) AND (@cursorId IS NULL OR missing>@cursorMissing OR (missing=@cursorMissing AND
        (sortValue ${compare} @cursorValue OR (sortValue=@cursorValue AND stableId>@cursorId))))
      ORDER BY ${order} LIMIT @take`,
      )
      .all({
        ...params,
        groupKey: request.groupKey ?? null,
        cursorId: cursor?.id ?? null,
        cursorMissing: cursor?.missing ?? null,
        cursorValue: cursor?.value ?? null,
        take: limit + 1,
      }) as Array<
      SourceNode & {
        missing: number;
        sortValue: string | number;
        stableId: string;
        groupKey: string;
        fileCount: number;
        thumbnailIds: string;
        otherMessages: number | null;
      }
    >;
    const kept = rows.slice(0, limit);
    const last = kept.at(-1);
    return {
      rows: kept.map((node) => {
        const row = displayRow(node);
        if (groupMessages && node.fileCount > 1) {
          row.messageGroup = {
            key: node.groupKey,
            count: node.fileCount,
            heading:
              node.messageSubject?.trim() ||
              node.messageExcerpt?.replaceAll('\uFFFC', '').trim().split(/\r?\n/, 1)[0]?.trim() ||
              node.sender ||
              'Attachments',
            thumbnailIds: JSON.parse(node.thumbnailIds) as string[],
          };
        } else if (node.otherMessages) row.otherMessages = node.otherMessages;
        return row;
      }),
      total: childTotal ?? total,
      generation,
      selected: selected ? displayRow(selected) : null,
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
      status: !s.enabled ? 'Disconnected' : s.phase === 'idle' ? 'Connected' : s.phase,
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
  const inboxSource = INBOX_FEED_SOURCES.filter(isStoredFileSource).find((s) => s === source);
  if (key.kind === 'attachment' && !inboxSource && source !== 'teams') return null;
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
  if (item.source === 'teams' && key.kind === 'attachment') {
    const detail = inspectContent(db, key.recordId);
    if (detail?.source !== 'teams' || !detail.files.some((file) => file.id === key.attachmentId)) return null;
    return {
      row,
      mime: null,
      state: 'online',
      pdf: false,
      actions: [],
      version,
      reason: 'A local copy of this Teams file is unavailable.',
      progress: null,
      origin: {
        subject: item.detail ?? '',
        excerpt: item.messageExcerpt,
        sender: row.from,
        accountLabel: row.accountLabel,
        timestamp: row.timestamp,
      },
    };
  }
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
