/** Public attachment facts for Ask; source-owned tables remain the authority. */
import { cidImageSql, outlookCopySql, outlookInlineImageSql } from './mailAttachmentPolicy';
import type { Db } from '../index';
import type {
  MediaKind,
  RetrievalMetadata,
  AttachmentCoverage,
  AttachmentAvailability,
  AttachmentFacts,
  AttachmentSummary,
} from '../../shared/web/sourceRetrieval';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { OUTLOOK_HELD_SQL } from '../outlook-mail/outlookMail';
import { INBOX_TABLE, inboxHeldWhere, inboxIdentitySql, type InboxAccount } from '../inbox/inboxIdentity';
import { acquisitionRetiredSql, SOURCE_DELETED_FILE_CODE } from './sourceRecordFiles';
import { WHATSAPP_MEDIA_EXPIRED } from '../whatsapp/whatsapp';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';

const mailKind = (a: string): string => `CASE
  WHEN lower(${a}.mime_type) LIKE 'image/%' THEN 'image'
  WHEN lower(${a}.mime_type) LIKE 'video/%' THEN 'video'
  WHEN lower(${a}.mime_type) LIKE 'audio/%' THEN 'audio'
  ELSE 'document' END`;
const imessageKind = (a: string): string => `CASE WHEN ${a}.is_sticker=1 THEN 'sticker'
  WHEN lower(coalesce(${a}.mime_type,'')) LIKE 'image/%' OR lower(coalesce(${a}.uti,'')) IN
    ('public.image','public.jpeg','public.png','com.compuserve.gif','org.webmproject.webp','public.heic','public.heif','public.tiff','com.microsoft.ico') THEN 'image'
  WHEN lower(coalesce(${a}.mime_type,'')) LIKE 'video/%' OR lower(coalesce(${a}.uti,'')) IN
    ('public.movie','public.video','public.mpeg-4','com.apple.quicktime-movie') THEN 'video'
  WHEN lower(coalesce(${a}.mime_type,'')) LIKE 'audio/%' OR lower(coalesce(${a}.uti,'')) IN
    ('public.audio','public.mp3','public.mpeg-4-audio','public.aac-audio','org.xiph.ogg','com.microsoft.waveform-audio') THEN 'audio'
  WHEN ${a}.mime_type IS NOT NULL THEN 'document' ELSE 'other' END`;
const whatsappKind = (a: string): string => `CASE ${a}.media_type
  WHEN 'image' THEN 'image' WHEN 'sticker' THEN 'sticker' WHEN 'video' THEN 'video'
  WHEN 'audio' THEN 'audio' WHEN 'document' THEN 'document' ELSE 'other' END`;
/** Slack lists a file's MIME type; a snippet, post or linked document without one is still a document; a deleted file is other. */
const slackKind = (a: string): string => `CASE
  WHEN ${a}.mode='tombstone' THEN 'other'
  WHEN lower(coalesce(${a}.mime_type,'')) LIKE 'image/%' THEN 'image'
  WHEN lower(coalesce(${a}.mime_type,'')) LIKE 'video/%' THEN 'video'
  WHEN lower(coalesce(${a}.mime_type,'')) LIKE 'audio/%' THEN 'audio'
  WHEN ${a}.mime_type IS NOT NULL OR ${a}.mode IN ('snippet','post','external') THEN 'document' ELSE 'other' END`;
/**
 * Outlook lists files and attached emails with a MIME type, classified as mail's are. A cloud link
 * (`reference`) carries no source-reported type (the mapper's octet-stream only stands in), so it is other, never an
 * image or document, and its descriptor has no MIME type.
 */
const outlookKind = (a: string): string => `CASE WHEN ${a}.kind='reference' THEN 'other' ELSE ${mailKind(a)} END`;
const outlookCopy = outlookCopySql('s');
/** Only a message in a held folder has attachment facts (D142). */
const OUTLOOK_HELD = `EXISTS(SELECT 1 FROM outlook_mail_messages m WHERE m.record_id=a.record_id AND ${OUTLOOK_HELD_SQL})`;

/** SQL predicate applied before candidate limits; uses the same kind expressions as descriptor reads. */
export function attachmentKindFilterSql(recordAlias: string): string {
  const sources: Array<[string, string, string, string]> = [
    ['gmail', 'gmail_attachments', mailKind('a'), 'a.body_format IS NULL'],
    ['apple-mail', 'apple_mail_attachments', mailKind('a'), 'a.body_format IS NULL'],
    ['imessage', 'imessage_attachments', imessageKind('a'), '1=1'],
    ['whatsapp', 'whatsapp_attachments', whatsappKind('a'), '1=1'],
    ['slack', 'slack_attachments', slackKind('a'), '1=1'],
    ['outlook-mail', 'outlook_mail_attachments', outlookKind('a'), OUTLOOK_HELD],
  ];
  return `(${sources
    .map(
      ([source, table, kind, extra]) =>
        `(${recordAlias}.kind='${source}' AND EXISTS(SELECT 1 FROM ${table} a WHERE a.record_id=${recordAlias}.record_id AND ${extra} AND (${kind})=?))`,
    )
    .join(' OR ')})`;
}

/** One bind per source-specific branch of attachmentKindFilterSql. */
export function attachmentKindFilterParams(kind: MediaKind): MediaKind[] {
  return [kind, kind, kind, kind, kind, kind];
}

/**
 * The Inbox sources whose files Brief stores as attachment rows. A Teams message reports its files in its payload, and
 * they open through the Teams action owner, never as a stored copy (unify-teams-shared-surfaces D6).
 */
export type StoredFileSource = Exclude<InboxSource, 'teams'>;
export const isStoredFileSource = (source: InboxSource): source is StoredFileSource => source !== 'teams';
/** A held Teams message `m` whose payload reports at least 1 file. */
const TEAMS_REPORTED_FILES = "m.payload IS NOT NULL AND json_array_length(m.payload,'$.message.files')>0";

/**
 * Per Inbox source: its attachment table, its file state table, and the rows that are attachments the source
 * reported (harmonize-inbox-view-controls D6), as the reader lists them. Mail body parts, mail images the body shows
 * in place, stickers and Slack tombstones are not.
 */
const REPORTED_ATTACHMENTS: Record<StoredFileSource, { table: string; files: string; reported: string }> = {
  gmail: {
    table: 'gmail_attachments',
    files: 'gmail_attachment_downloads',
    reported: `a.body_format IS NULL AND NOT ${cidImageSql('a')}`,
  },
  'apple-mail': {
    table: 'apple_mail_attachments',
    files: 'apple_mail_attachment_downloads',
    reported: `a.body_format IS NULL AND NOT ${cidImageSql('a')}`,
  },
  'outlook-mail': {
    table: 'outlook_mail_attachments',
    files: 'outlook_mail_attachment_downloads',
    reported: `NOT ${outlookInlineImageSql}`,
  },
  imessage: {
    table: 'imessage_attachments',
    files: 'imessage_attachment_copies',
    reported: `(${imessageKind('a')})<>'sticker'`,
  },
  whatsapp: {
    table: 'whatsapp_attachments',
    files: 'whatsapp_attachment_downloads',
    reported: `(${whatsappKind('a')})<>'sticker'`,
  },
  slack: { table: 'slack_attachments', files: 'slack_attachment_downloads', reported: "a.mode<>'tombstone'" },
};

/**
 * The Inbox conversations with a reported attachment (harmonize-inbox-view-controls D6), per account of `accounts`:
 * the conversation identity (inboxIdentitySql) of every held message with at least 1 attachment its source reported.
 * A file counts whether or not Brief holds its bytes; a file whose record was deleted at source before it was held
 * (availability()'s cancelled `SOURCE_DELETED_FILE_CODE` state) does not. Each statement walks the source's attachment
 * rows (CROSS JOIN keeps SQLite from walking the accounts' messages) and seeks each row's message by its key. Every
 * account of `accounts` has an entry; it is empty when no conversation qualifies.
 */
export function conversationsWithAttachments(db: Db, accounts: readonly InboxAccount[]): Map<string, Set<string>> {
  const sets = new Map(accounts.map((a) => [a.id, new Set<string>()]));
  for (const source of new Set(accounts.map((a) => a.source))) {
    const ids = accounts.filter((a) => a.source === source).map((a) => a.id);
    if (!isStoredFileSource(source)) {
      const reported = db
        .prepare(
          `SELECT DISTINCT m.account_id account,${inboxIdentitySql(source)} identity FROM ${INBOX_TABLE[source]} m
          WHERE m.account_id IN (${ids.map(() => '?').join(',')}) AND ${TEAMS_REPORTED_FILES} AND ${inboxHeldWhere(source)}`,
        )
        .all(...ids) as Array<{ account: string; identity: string }>;
      for (const row of reported) sets.get(row.account)?.add(row.identity);
      continue;
    }
    const { table, files, reported } = REPORTED_ATTACHMENTS[source];
    const rows = db
      .prepare(
        `SELECT DISTINCT m.account_id account,${inboxIdentitySql(source)} identity
      FROM ${table} a CROSS JOIN ${INBOX_TABLE[source]} m ON m.record_id=a.record_id
      WHERE m.account_id IN (${ids.map(() => '?').join(',')}) AND ${reported}
        AND NOT EXISTS(SELECT 1 FROM ${files} s WHERE s.attachment_id=a.id AND s.state='cancelled' AND s.error_code=?)
        AND ${inboxHeldWhere(source)}`,
      )
      .all(...ids, SOURCE_DELETED_FILE_CODE) as Array<{ account: string; identity: string }>;
    for (const row of rows) sets.get(row.account)?.add(row.identity);
  }
  return sets;
}

const safeName = (name: string | null): string | null => {
  if (!name) return null;
  const last = name
    .replaceAll('\\', '/')
    .split('/')
    .at(-1)
    ?.replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return last || null;
};
type AttachmentRow = {
  kind: MediaKind;
  filename: string | null;
  mime_type: string | null;
  declared_size: number | null;
  state: string | null;
  error_code?: string | null;
  has_inline?: number;
};
const availability = (state: string | null, inline = false, code: string | null = null): AttachmentAvailability => {
  if (inline || state === 'downloaded' || state === 'copied') return 'available';
  // The record was deleted at source before this file was held: it is never acquired (retain-deleted-source-records).
  if (state === 'cancelled' && code === SOURCE_DELETED_FILE_CODE) return 'unavailable';
  if (state === 'missing' || state === 'unavailable' || state === 'failed') return 'unavailable';
  if (
    state === 'pending' ||
    state === 'on-demand' ||
    state === 'downloading' ||
    state === 'copying' ||
    state === 'not-downloaded'
  )
    return 'not-downloaded';
  return 'unknown';
};

export function readAttachmentFacts(db: Db, source: RetrievalMetadata['source'], recordId: string): AttachmentFacts {
  let rows: AttachmentRow[];
  let coverage: AttachmentCoverage = 'complete';
  switch (source) {
    case 'gmail':
      rows = db
        .prepare(
          `SELECT ${mailKind('a')} kind,a.filename,a.mime_type,a.declared_size,s.state,s.error_code,(a.inline_data IS NOT NULL) has_inline
        FROM gmail_attachments a LEFT JOIN gmail_attachment_downloads s ON s.attachment_id=a.id
        WHERE a.record_id=? AND a.body_format IS NULL ORDER BY a.part_key`,
        )
        .all(recordId) as AttachmentRow[];
      break;
    case 'apple-mail': {
      const row = db
        .prepare('SELECT attachment_coverage coverage FROM apple_mail_messages WHERE record_id=?')
        .get(recordId) as { coverage: string } | undefined;
      coverage = row?.coverage === 'complete' ? 'complete' : 'unknown';
      rows = db
        .prepare(
          `SELECT ${mailKind('a')} kind,a.filename,a.mime_type,a.declared_size,s.state,s.error_code
        FROM apple_mail_attachments a LEFT JOIN apple_mail_attachment_downloads s ON s.attachment_id=a.id
        WHERE a.record_id=? AND a.body_format IS NULL ORDER BY a.part_key`,
        )
        .all(recordId) as AttachmentRow[];
      break;
    }
    case 'imessage':
      rows = db
        .prepare(
          `SELECT ${imessageKind('a')} kind,coalesce(nullif(a.transfer_name,''),a.filename) filename,a.mime_type,a.declared_size,
        CASE WHEN a.original_missing=1 AND s.state IS NULL THEN 'missing' ELSE s.state END state,s.error_code
        FROM imessage_attachments a LEFT JOIN imessage_attachment_copies s ON s.attachment_id=a.id
        WHERE a.record_id=? ORDER BY a.ordinal`,
        )
        .all(recordId) as AttachmentRow[];
      break;
    case 'whatsapp':
      rows = db
        .prepare(
          `SELECT ${whatsappKind('a')} kind,a.filename,a.mime_type,a.declared_size,
        CASE WHEN s.state='downloaded' THEN s.state WHEN a.unavailable_at IS NOT NULL THEN 'unavailable' ELSE s.state END state,s.error_code
        FROM whatsapp_attachments a LEFT JOIN whatsapp_attachment_downloads s ON s.attachment_id=a.id
        WHERE a.record_id=? ORDER BY a.ordinal`,
        )
        .all(recordId) as AttachmentRow[];
      break;
    case 'slack':
      // A file Slack serves no bytes for (a linked document, a deleted file) is unavailable from the start (slack.ts).
      // Name and type only: never Slack's file URL or the private copy's path.
      rows = db
        .prepare(
          `SELECT ${slackKind('a')} kind,coalesce(nullif(a.name,''),a.title) filename,a.mime_type,a.declared_size,
        CASE WHEN a.downloadable=0 THEN 'unavailable' ELSE s.state END state,s.error_code
        FROM slack_attachments a LEFT JOIN slack_attachment_downloads s ON s.attachment_id=a.id
        WHERE a.record_id=? ORDER BY a.ordinal`,
        )
        .all(recordId) as AttachmentRow[];
      break;
    case 'outlook-mail': {
      // A message outside the held folders is not Brief's to describe: its coverage is unsupported, never an empty list.
      const held = db
        .prepare(`SELECT 1 FROM outlook_mail_messages m WHERE m.record_id=? AND ${OUTLOOK_HELD_SQL}`)
        .get(recordId);
      if (!held) return { coverage: 'unsupported', attachments: [] };
      // A cloud link's job starts settled as missing (outlookMail.ts), so it reads unavailable. Name only: never its link.
      rows = db
        .prepare(
          `SELECT ${outlookKind('a')} kind,${outlookCopy.name} filename,
          CASE WHEN a.kind='reference' THEN NULL ELSE ${outlookCopy.mime} END mime_type,${outlookCopy.size} declared_size,s.state,s.error_code
        FROM outlook_mail_attachments a LEFT JOIN outlook_mail_attachment_downloads s ON s.attachment_id=a.id
        WHERE a.record_id=? ORDER BY a.rowid`,
        )
        .all(recordId) as AttachmentRow[];
      break;
    }
    default:
      return { coverage: 'unsupported', attachments: [] };
  }
  return {
    coverage,
    attachments: rows.map((r) => ({
      kind: r.kind,
      filename: safeName(r.filename),
      mimeType: r.mime_type,
      declaredSize: r.declared_size,
      availability: availability(r.state, r.has_inline === 1, r.error_code ?? null),
    })),
  };
}

export function attachmentKindSummary(facts: AttachmentFacts): AttachmentSummary {
  return { coverage: facts.coverage, kinds: [...new Set(facts.attachments.map((a) => a.kind))] };
}

export function conversationFileDownloads(
  db: Db,
  source: StoredFileSource,
  recordId: string,
): Array<{ id: string; filename: string }> {
  return db
    .prepare(
      `SELECT attachmentId id,title filename FROM (${knowledgeAttachmentSourceSql(source)} AND r.id=?) WHERE activation='fetch'`,
    )
    .all(recordId) as Array<{ id: string; filename: string }>;
}

/** Stored file rows with the same attachment definition used by Inbox. */
export function knowledgeAttachmentSourceSql(source: StoredFileSource, indexing = false): string {
  const { table, files, reported } = REPORTED_ATTACHMENTS[source];
  const copy = source === 'outlook-mail' ? outlookCopy : undefined;
  const name =
    source === 'slack'
      ? "coalesce(nullif(a.name,''),a.title)"
      : source === 'imessage'
        ? "coalesce(nullif(a.transfer_name,''),a.filename)"
        : (copy?.name ?? 'a.filename');
  const participant = source === 'imessage' ? 'p.value' : "coalesce(nullif(p.name,''),p.value)";
  const who =
    source === 'slack'
      ? 'coalesce(m.sender_name,m.sender_user_id)'
      : `(SELECT ${participant}
         FROM ${INBOX_TABLE[source].slice(0, -1)}_participants p WHERE p.record_id=m.record_id AND p.role='sender' ORDER BY p.ordinal LIMIT 1)`;
  const mail = source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail';
  const conversation =
    source === 'slack'
      ? 'm.conversation_name'
      : source === 'whatsapp'
        ? '(SELECT name FROM whatsapp_chats WHERE account_id=m.account_id AND chat_jid=m.chat_jid)'
        : source === 'imessage'
          ? '(SELECT display_name FROM imessage_chats WHERE account_id=m.account_id AND chat_guid=m.chat_guid)'
          : 'NULL';
  const subject = mail ? "nullif(trim(m.title),'')" : 'NULL';
  const unserved =
    source === 'slack'
      ? 'a.downloadable=0 OR '
      : source === 'whatsapp'
        ? 'a.unavailable_at IS NOT NULL OR '
        : source === 'imessage'
          ? 'a.original_missing=1 OR '
          : source === 'outlook-mail'
            ? "a.kind='reference' OR "
            : '';
  const supportsOnDemand = source === 'slack' || source === 'whatsapp';
  const sizeWithheld = !supportsOnDemand
    ? `WHEN (s.state='pending' AND s.requested_at IS NULL AND
       (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=${automaticDownloadLimitBytesFor(source)}))
       OR (s.state='failed' AND s.error_code='attachment-auto-size-limit') THEN 'fetch'`
    : '';
  const expiredWhatsapp =
    source === 'whatsapp' ? ` OR (s.state='unavailable' AND s.error_code='${WHATSAPP_MEDIA_EXPIRED}')` : '';
  const localOnly = source === 'apple-mail' ? " OR s.state='not-downloaded'" : '';
  const blocked =
    source === 'whatsapp'
      ? `(a.unavailable_at IS NOT NULL AND coalesce(s.error_code,'')<>'${WHATSAPP_MEDIA_EXPIRED}') OR `
      : unserved;
  return `SELECT ${indexing ? 'r.revision AS rr,c.generation AS gen,' : ''}'attachment' kind,r.id itemId,a.id attachmentId,r.kind source, r.account_id accountId,
    coalesce(sa.label,sa.account_key) accountLabel, m.timestamp timestamp,
    coalesce(nullif(${name},''),'Attachment') title, ${who} sender,
    ${conversation} detail, substr(${subject},1,300) messageSubject,
    CASE WHEN m.normalized_status IN ('ok','partial') THEN substr(m.normalized_body,1,800) END messageExcerpt,
    ${copy?.mime ?? 'a.mime_type'} mime, ${copy?.size ?? 'a.declared_size'} sizeBytes,
    CASE WHEN s.state IN ('downloaded','copied') THEN 'local'
      WHEN s.state='failed' AND s.error_code='attachment-auto-size-limit' AND c.enabled=1 THEN 'online'
      WHEN ${unserved}s.state IN ('unavailable','missing','failed','cancelled') OR c.enabled=0 THEN 'unavailable'
      ELSE 'online' END availability,s.fingerprint fingerprint,
    CASE
      WHEN c.enabled=0 OR ${blocked}r.state<>'live' OR ${acquisitionRetiredSql(table, 'a.id')} THEN NULL
      ${supportsOnDemand ? `WHEN s.state='on-demand'${expiredWhatsapp} THEN 'fetch'` : ''}
      ${sizeWithheld}
      WHEN s.state IN ('missing','failed','cancelled')${localOnly} THEN 'retry'
      END activation,
    CASE WHEN s.state IN ('downloaded','copied') AND length(s.digest)=64 AND s.digest NOT GLOB '*[^0-9a-f]*' THEN s.digest END contentDigest
    FROM ${table} a CROSS JOIN ${INBOX_TABLE[source]} m ON m.record_id=a.record_id
    JOIN source_records r ON r.id=m.record_id
    JOIN source_accounts sa ON sa.id=r.account_id JOIN source_connections c ON c.account_id=r.account_id
    LEFT JOIN ${files} s ON s.attachment_id=a.id
    WHERE r.kind='${source}' AND ${reported}
      AND (s.error_code IS NULL OR s.error_code<>'${SOURCE_DELETED_FILE_CODE}')
      ${source === 'outlook-mail' ? 'AND m.held=1' : ''}`;
}
