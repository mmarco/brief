/**
 * Slack's authoritative storage (add-slack-source). One source kind, two
 * record types (D117): a message lands in slack_messages (with its files in
 * slack_attachments and their download jobs), a profile card in
 * slack_profiles. Every mutation participates in the caller's transaction.
 * Nothing here reads or writes canonical Contacts.
 *
 * Absence is never deletion (D122): the connector emits no delete mutation;
 * `remove` runs only for the user's own data deletion.
 */
import { randomUUID } from 'node:crypto';
import { stmt } from '../statements';
import type { Db } from '../index';
import {
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  writeAttachments,
  type AttachmentTables,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import { fingerprint } from '../../source/fingerprint';
import {
  requireSource,
  validateScope,
  type SlackAttachment,
  type SlackConversationKind,
  type SlackMessageFields,
  type SlackParticipant,
  type SlackParty,
  type SlackProfileFields,
  type SlackReaction,
  type SourcePayloads,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
import { readSourceRecords, type SourceRecord } from '../source/sourceRecords';
import { readSourceVersion } from '../source/sourceVersions';
import { autoDownloadMessageAttachment, automaticDownloadLimitFor } from '../../shared/web/messageAttachmentSize';

type Payload = SourcePayloads['slack'];
type MessagePayload = Payload & SlackMessageFields;
type ProfilePayload = Payload & SlackProfileFields;

interface MessageRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  team_id: string;
  conversation_id: string;
  conversation_kind: SlackConversationKind;
  conversation_name: string;
  members_json: string;
  ts: string;
  thread_ts: string | null;
  reply_count: number;
  timestamp: number;
  sender_user_id: string | null;
  sender_name: string | null;
  sender_bot: number;
  participants_json: string;
  direction: 'incoming' | 'outgoing';
  system: number;
  subtype: string | null;
  mentions_self: number;
  edited_at: number | null;
  reactions_json: string;
  deep_link: string | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
}
interface ProfileRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  team_id: string;
  user_id: string;
  handle: string;
  real_name: string | null;
  display_name: string | null;
  job_title: string | null;
  email: string | null;
  phone: string | null;
  bot: number;
  deactivated: number;
  external: number;
  is_self: number;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
}
export interface SlackAttachmentRow {
  id: string;
  record_id: string;
  attachment_key: string;
  ordinal: number;
  name: string | null;
  title: string | null;
  mime_type: string | null;
  declared_size: number | null;
  mode: string;
  downloadable: number;
  fingerprint: string;
  external_url: string | null;
}

/** Slack serves no bytes for this file (an external link, a post, a tombstone). */
export const SLACK_FILE_NOT_DOWNLOADABLE = 'slack-file-not-downloadable';
/** Slack no longer serves the file (deleted, or the user lost access). */
export const SLACK_FILE_GONE = 'slack-file-gone';

function downloadFingerprint(a: SlackAttachment): string {
  return fingerprint({ key: a.key, name: a.name, mimeType: a.mimeType, size: a.size, mode: a.mode });
}
/** The state a new download job starts in: a file without bytes is reported, never attempted. */
export function initialSlackDownload(a: Pick<SlackAttachment, 'downloadable' | 'size'>): {
  state: 'pending' | 'on-demand' | 'unavailable';
  error_code: string | null;
} {
  if (!a.downloadable) return { state: 'unavailable', error_code: SLACK_FILE_NOT_DOWNLOADABLE };
  return {
    state: autoDownloadMessageAttachment(a.size, automaticDownloadLimitFor('slack')) ? 'pending' : 'on-demand',
    error_code: null,
  };
}

export function slackAttachments(db: Db, recordId: string): SlackAttachmentRow[] {
  return stmt(db, 'SELECT * FROM slack_attachments WHERE record_id=? ORDER BY ordinal').all(
    recordId,
  ) as SlackAttachmentRow[];
}
/** Called before cascades; the cleanup table deliberately has no parent FK. */
export function queueSlackFileRemoval(db: Db, attachmentId: string): void {
  const row = stmt(
    db,
    'SELECT account_id,relative_path,temp_path FROM slack_attachment_downloads WHERE attachment_id=?',
  ).get(attachmentId) as { account_id: string; relative_path: string | null; temp_path: string | null } | undefined;
  if (!row) return;
  for (const path of [row.relative_path, row.temp_path])
    if (path)
      stmt(db, 'INSERT OR IGNORE INTO slack_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
        randomUUID(),
        row.account_id,
        path,
      );
}

const ATTACHMENTS: AttachmentTables<SlackAttachment, SlackAttachmentRow> = {
  table: 'slack_attachments',
  jobTable: 'slack_attachment_downloads',
  rows: slackAttachments,
  rowKey: (row) => row.attachment_key,
  key: (a) => a.key,
  fingerprint: downloadFingerprint,
  columns: (a, ordinal) => ({
    attachment_key: a.key,
    ordinal,
    name: a.name,
    title: a.title,
    mime_type: a.mimeType,
    declared_size: a.size,
    mode: a.mode,
    downloadable: Number(a.downloadable),
    external_url: a.externalUrl,
  }),
  job: initialSlackDownload,
  unchanged(db, old, a, ordinal) {
    stmt(db, 'UPDATE slack_attachments SET ordinal=?,title=?,downloadable=?,external_url=? WHERE id=?').run(
      ordinal,
      a.title,
      Number(a.downloadable),
      a.externalUrl,
      old.id,
    );
  },
  queueRemoval: queueSlackFileRemoval,
};

function writeMessage(db: Db, record: SourceRecord, stored: StoredSource, p: MessagePayload): void {
  requireSource(p.timestamp !== null, 'slack-missing-timestamp');
  const row: MessageRow = {
    record_id: record.id,
    account_id: record.account_id,
    team_id: p.teamId,
    conversation_id: p.conversationId,
    conversation_kind: p.conversation.kind,
    conversation_name: p.conversation.name,
    members_json: JSON.stringify(p.conversation.members),
    ts: p.ts,
    thread_ts: p.threadTs,
    reply_count: p.replyCount,
    timestamp: p.timestamp,
    sender_user_id: p.sender?.userId ?? null,
    sender_name: p.sender?.name ?? null,
    sender_bot: Number(p.sender?.bot ?? false),
    participants_json: JSON.stringify(p.participants),
    direction: p.direction,
    system: Number(p.system),
    subtype: p.subtype,
    mentions_self: Number(p.mentionsSelf),
    edited_at: p.editedAt,
    reactions_json: JSON.stringify(p.reactions),
    deep_link: p.deepLink ?? null,
    context: p.context,
    title: p.title,
    body: p.body,
    body_format: p.bodyFormat,
    body_status: p.bodyStatus,
    preview: p.preview ?? null,
    ...normalizedColumns(stored.normalized),
  };
  upsertColumns(db, 'slack_messages', row);
  writeAttachments(db, ATTACHMENTS, record, p.attachments);
}

function writeProfile(db: Db, record: SourceRecord, stored: StoredSource, p: ProfilePayload): void {
  const row: ProfileRow = {
    record_id: record.id,
    account_id: record.account_id,
    team_id: p.teamId,
    user_id: p.userId,
    handle: p.handle,
    real_name: p.realName,
    display_name: p.displayName,
    job_title: p.jobTitle,
    email: p.email,
    phone: p.phone,
    bot: Number(p.bot),
    deactivated: Number(p.deactivated),
    external: Number(p.external),
    is_self: Number(p.self),
    context: p.context,
    title: p.title,
    body: p.body,
    body_format: p.bodyFormat,
    body_status: p.bodyStatus,
    preview: p.preview ?? null,
    ...normalizedColumns(stored.normalized),
  };
  upsertColumns(db, 'slack_profiles', row);
}

const parse = <T>(json: string): T => JSON.parse(json) as T;

export const slackRepository: SourceRepository = {
  source: 'slack',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'slack-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'slack', 'source-mismatch');
    if (p.type === 'profile') writeProfile(db, record, stored, p);
    else writeMessage(db, record, stored, p);
  },
  readStored(db, record): StoredSource | undefined {
    const m = stmt(db, 'SELECT * FROM slack_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as MessageRow | undefined;
    if (m) {
      const attachments = slackAttachments(db, record.id).map((a): SlackAttachment => ({
        key: a.attachment_key,
        name: a.name,
        title: a.title,
        mimeType: a.mime_type,
        size: a.declared_size,
        mode: a.mode,
        downloadable: a.downloadable === 1,
        externalUrl: a.external_url,
      }));
      const participants = parse<SlackParticipant[]>(m.participants_json);
      const sender =
        participants.find((x) => x.role === 'sender')?.party ??
        (m.sender_user_id
          ? {
              userId: m.sender_user_id,
              value: `slack:${m.team_id}:${m.sender_user_id}`,
              name: m.sender_name,
              bot: m.sender_bot === 1,
            }
          : null);
      const payload: Payload = {
        source: 'slack',
        type: 'message',
        nativeKey: record.native_key,
        teamId: m.team_id,
        conversationId: m.conversation_id,
        conversation: {
          kind: m.conversation_kind,
          name: m.conversation_name,
          members: parse<SlackParty[]>(m.members_json),
        },
        ts: m.ts,
        threadTs: m.thread_ts,
        replyCount: m.reply_count,
        sender,
        participants,
        direction: m.direction,
        system: m.system === 1,
        subtype: m.subtype,
        mentionsSelf: m.mentions_self === 1,
        editedAt: m.edited_at,
        attachments,
        reactions: parse<SlackReaction[]>(m.reactions_json).map((r) => ({ ...r, users: r.users ?? [] })),
        context: m.context,
        title: m.title,
        timestamp: m.timestamp,
        body: m.body,
        bodyFormat: m.body_format,
        bodyStatus: m.body_status,
        ...(m.preview === null ? {} : { preview: m.preview }),
        ...(m.deep_link === null ? {} : { deepLink: m.deep_link }),
      };
      return { payload, normalized: readNormalized(m) };
    }
    const r = stmt(db, 'SELECT * FROM slack_profiles WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as ProfileRow | undefined;
    if (!r) return;
    const payload: Payload = {
      source: 'slack',
      type: 'profile',
      nativeKey: record.native_key,
      teamId: r.team_id,
      userId: r.user_id,
      handle: r.handle,
      realName: r.real_name,
      displayName: r.display_name,
      jobTitle: r.job_title,
      email: r.email,
      phone: r.phone,
      bot: r.bot === 1,
      deactivated: r.deactivated === 1,
      external: r.external === 1,
      self: r.is_self === 1,
      context: r.context,
      title: r.title,
      timestamp: null,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      ...(r.preview === null ? {} : { preview: r.preview }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'slack-transaction-required');
    for (const a of slackAttachments(db, record.id)) queueSlackFileRemoval(db, a.id);
    stmt(db, 'DELETE FROM slack_messages WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
    stmt(db, 'DELETE FROM slack_profiles WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope(db, account, scope, after, limit) {
    if (scope.kind === 'time') return enumerateScopeByTable(db, 'slack_messages', account, scope, after, limit);
    return stmt(
      db,
      "SELECT * FROM source_records WHERE account_id=? AND state='live' AND id>? ORDER BY id LIMIT ?",
    ).all(account, after, limit) as SourceRecord[];
  },
};

export function slackBodyState(db: Db, account: string, conversation: string, ts: string) {
  return stmt(db, 'SELECT body,edited_at FROM slack_messages WHERE account_id=? AND conversation_id=? AND ts=?').get(
    account,
    conversation,
    ts,
  ) as { body: string; edited_at: number | null } | undefined;
}

// A timestamp read has no directory. Only the immediately preceding version of the
// same message and edit can supply missing party facts. Never replay an earlier body.
const lostParties = `SELECT prev.id AS versionId,prev.source_revision AS sourceRevision
 FROM source_record_lifecycle l JOIN source_record_versions cur ON cur.id=l.current_version_id
 JOIN source_record_versions prev ON prev.record_id=cur.record_id AND prev.seq=cur.seq-1
 WHERE l.record_id=m.record_id AND l.state='current' AND cur.record_id=m.record_id
 AND prev.account_id=m.account_id AND prev.source='slack'
 AND json_extract(prev.value_json,'$.payload.body')=''
 AND json_extract(prev.value_json,'$.payload.sender.name') IS NOT NULL
 AND json_extract(prev.value_json,'$.payload.sender.userId')=m.sender_user_id
 AND json_extract(prev.value_json,'$.payload.editedAt') IS m.edited_at`;

export function slackRepairBase(db: Db, account: string, key: string) {
  const record = readSourceRecords(db, account, [key]).get(key);
  if (!record || record.state !== 'live') return;
  const held = slackRepository.readStored(db, record)?.payload;
  if (held?.source !== 'slack' || held.type !== 'message') return;
  if (!held.sender || held.sender.name !== null) return held;
  const ref = stmt(
    db,
    `SELECT v.id versionId,v.source_revision sourceRevision FROM slack_messages m
 JOIN source_record_versions v ON v.record_id=m.record_id
 WHERE m.record_id=? AND v.id IN (SELECT versionId FROM (${lostParties}))`,
  ).get(record.id) as { versionId: string; sourceRevision: number } | undefined;
  if (!ref) return held;
  const previous = readSourceVersion(db, { ...ref, recordId: record.id })?.value.payload;
  if (
    previous?.source !== 'slack' ||
    previous.type !== 'message' ||
    previous.nativeKey !== key ||
    previous.teamId !== held.teamId ||
    previous.threadTs !== held.threadTs ||
    previous.sender?.userId !== held.sender.userId
  )
    return held;
  return { ...held, sender: previous.sender, participants: previous.participants, conversation: previous.conversation };
}

export function slackBodyCandidates(db: Db, account: string, lower: number, after: string) {
  return stmt(
    db,
    `SELECT r.native_key AS key,m.conversation_id AS conversationId,m.ts,m.thread_ts AS thread,
 (CASE WHEN m.subtype IS NULL AND NOT EXISTS(SELECT 1 FROM slack_attachments a WHERE a.record_id=m.record_id)
 THEN '0:' ELSE '1:' END)||r.native_key AS resume_key,
 CASE WHEN m.sender_name IS NULL AND m.sender_user_id IS NOT NULL THEN EXISTS(${lostParties}) ELSE 0 END AS restore_parties
 FROM slack_messages m JOIN source_records r ON r.id=m.record_id JOIN slack_conversations c
 ON c.account_id=m.account_id AND c.conversation_id=m.conversation_id
 WHERE m.account_id=? AND (restore_parties=1 OR (m.body_status='source-empty' AND resume_key>?)) AND m.timestamp>=? AND r.state='live'
 AND m.system=0 AND c.selected=1 AND c.unavailable_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM source_set_aside_items i WHERE i.account_id=m.account_id AND i.kind='message' AND i.item_key=r.native_key)
 ORDER BY restore_parties DESC,resume_key LIMIT 5`,
  ).all(account, after, lower) as Array<{
    restore_parties: number;
    resume_key: string;
    key: string;
    conversationId: string;
    ts: string;
    thread: string | null;
  }>;
}
