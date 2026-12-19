import { isFailureCode } from '../../shared/web/sourceFailureCodes';
/**
 * Read-only product shapes for Content. A static reader per storage path:
 * Gmail, Apple Mail (appleMailInspection.ts), Outlook Mail (outlookMailInspection.ts), Google Calendar
 * (googleCalendarInspection.ts), WhatsApp (whatsappInspection.ts) and iMessage read their source
 * tables, as do Apple Notes and Apple Calendar. No table name comes from a
 * request, and accounts whose deletion is pending are hidden. Parties are named
 * by the Contact holding their identity (recordContacts.ts), read live.
 */
import { mailBodyOrInlineSql } from './mailAttachmentPolicy';
import type { Db } from '../index';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';
import { assertNever } from '../../shared/web/assertNever';
import {
  appleCalendarSummaries,
  listAppleCalendarContent,
  inspectAppleCalendar,
} from '../apple/appleCalendarInspection';
import {
  INSPECTION_SOURCES,
  CARD_SOURCES,
  type AccountContentRequest,
  type AccountContentResult,
  type InspectionSource,
  type InspectionSummary,
  type InspectionItem,
  type InspectionDetail,
  type InspectionPage,
  type InspectionListRequest,
  type InboxSourceListRequest,
  type GmailDetail,
  type ImessageDetail,
  type MailAttachment,
  type MailParticipant,
  type MessageAttachment,
} from '../../shared/web/sourceInspection';
import { accountGroupKey, resolveAccountGroupMembers } from '../../shared/web/accountGroups';
import { SOURCE_DESCRIPTORS } from '../../shared/web/sourceDescriptors';
import { accountsInMode, getAccountMode } from '../accountMode';
import {
  prioritizedFilter,
  decorateAttentionRows,
  unwrapAttentionCursor,
  wrapAttentionCursor,
} from '../inbox/inboxAttention';
import { isInboxSource, listWhere, type InboxFilter } from '../inbox/inboxMembership';
import { MAX_LIMIT, encodeCursor, decodeCursor } from '../_cursor';
import { currentRecordSql, getSourceRecord } from './sourceRecords';
import { accessLostStatus, deletedAtSourceCount, deletedAtSourceStatuses, isContentBrowsable } from './sourceLifecycle';
import { stmt } from '../statements';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';
import { ownAddressSet } from '../searchPlace';
import {
  chatLabel,
  contactByIdentity,
  contactsOfRecord,
  directCounterpart,
  mailRowPerson,
  mailSenderLabel,
  mailSenders,
  recordContacts,
  rowPerson,
} from '../contacts/recordContacts';
import { getSourceAccount, getSourceConnection, phaseHidden, type SourceAccount } from './sourceAccounts';
import { sourceSyncBase } from './sourceSyncStatus';
import { gmailAccounts } from '../gmail/gmailAccounts';
import { imessageAccounts } from '../imessage/imessageAccounts';
import { appleMailSummaries, listAppleMailContent, inspectAppleMail } from '../apple/appleMailInspection';
import {
  outlookMailSummaries,
  listOutlookMailContent,
  inspectOutlookMail,
} from '../outlook-mail/outlookMailInspection';
import { OUTLOOK_HELD_SQL } from '../outlook-mail/outlookMail';
import {
  googleCalendarSummaries,
  listGoogleCalendarContent,
  inspectGoogleCalendar,
} from '../google/googleCalendarInspection';
import { appleNotesSummaries, listAppleNotesContent, inspectAppleNotes } from '../apple/appleNotesInspection';
import { whatsappSummaries, listWhatsappContent, inspectWhatsapp } from '../whatsapp/whatsappInspection';
import { slackSummaries, listSlackContent, inspectSlack } from '../slack/slackInspection';
import { teamsSummaries, listTeamsContent, inspectTeams } from '../teams/teamsInspection';
import { obsidianSummaries, listObsidianContent, inspectObsidian } from '../obsidian/obsidianInspection';
import { googleDriveSummaries, listGoogleDriveContent, inspectGoogleDrive } from '../google/googleDriveInspection';
import { requireSource } from '../../source/contract';
import {
  normalizeInspectionFile,
  cleanText as clean,
  cleanTextOrNull,
  MIN_TIMESTAMP,
  afterTimestampCursor as after,
  afterTimestampCursorArgs as afterArgs,
  timestampCursorOf,
  pageOf,
  listableAccount,
  emptyPage,
  type TimestampCursor as Cursor,
} from './inspectionHelpers';
const deleting = (db: Db, id: string) => phaseHidden(getSourceConnection(db, id).phase);
const iso = (ms: number | null) => (ms === null ? 'Not recorded' : new Date(ms).toISOString());
type Row = Omit<InspectionItem, 'source' | 'accountId'>;
function page(request: InspectionListRequest, rows: Row[]): InspectionPage {
  const { items, nextCursor } = pageOf(rows, request.limit, timestampCursorOf);
  return {
    rows: items.map((r) => ({
      ...r,
      title: cleanTextOrNull(r.title),
      preview: clean(r.preview),
      ...(r.label === undefined ? {} : { label: cleanTextOrNull(r.label) }),
      source: request.source,
      accountId: request.accountId ?? null,
    })),
    nextCursor,
  };
}

// ─── Gmail ────────────────────────────────────────────────────────────────
/**
 * Stored and incomplete-body counts, each answered by an index. The status is
 * the row's last column, behind the inline bodies: summing it over every row
 * read them all (650 ms warm on 27k messages), so incomplete bodies are
 * counted through the partial index of migration 044 instead.
 */
export function gmailBodyCounts(db: Db, accountId: string): { count: number; pendingBodies: number } {
  // Current messages only: a Gmail deletion keeps its retained row (currentRecordSql).
  const count = (
    stmt(
      db,
      `SELECT count(*) n FROM gmail_messages m WHERE m.account_id=? AND ${currentRecordSql('m', '?', 'active')}`,
    ).get(accountId, accountId) as { n: number }
  ).n;
  const pendingBodies = (
    stmt(
      db,
      `SELECT count(*) n FROM gmail_messages m WHERE m.account_id=? AND m.normalized_status IN ('not-downloaded','partial','failed') AND ${currentRecordSql('m', '?', 'active')}`,
    ).get(accountId, accountId) as { n: number }
  ).n;
  return { count, pendingBodies };
}
function gmailSummaries(db: Db): InspectionSummary[] {
  const accounts = gmailAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'gmail',
        accountId: null,
        label: 'Gmail',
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
    const count = gmailBodyCounts(db, account.id);
    const files = db
      .prepare(
        `SELECT coalesce(sum(d.state='downloading' OR (d.state='pending' AND (d.requested_at IS NOT NULL OR EXISTS(SELECT 1 FROM gmail_attachments a WHERE a.id=d.attachment_id AND (${mailBodyOrInlineSql} OR (a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<${automaticDownloadLimitBytesFor('gmail')})))))),0) pendingAttachments,coalesce(sum(state IN ('failed','missing') AND coalesce(error_code,'')<>'attachment-auto-size-limit'),0) failedAttachments,coalesce(sum(state='downloaded'),0) storedAttachments FROM gmail_attachment_downloads d
        WHERE d.account_id=? AND d.attachment_id NOT IN (SELECT a.id FROM gmail_attachments a JOIN source_records r ON r.id=a.record_id WHERE r.account_id=? AND r.state='deleted')`,
      )
      .get(account.id, account.id) as {
      pendingAttachments: number;
      failedAttachments: number;
      storedAttachments: number;
    };
    const phase = db
      .prepare(
        'SELECT phase,last_success_at lastSuccess,lower_bound lowerBound,cleanup_error cleanupError FROM gmail_cutover_state WHERE account_id=?',
      )
      .get(account.id) as
      { phase: string; lastSuccess: number | null; lowerBound: number | null; cleanupError: string | null } | undefined;
    return {
      source: 'gmail' as const,
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      address: clean(account.account_key),
      enabled: !!connection.enabled,
      ...(hidden
        ? { count: 0, pendingBodies: 0, pendingAttachments: 0, failedAttachments: 0, storedAttachments: 0 }
        : { ...count, ...files }),
      phase: hidden ? 'cleanup-pending' : (phase?.phase ?? 'not-imported'),
      lastSuccess: phase?.lastSuccess ?? null,
      lowerBound: phase?.lowerBound ?? null,
      cleanupError: phase?.cleanupError ?? null,
    };
  });
}
function gmailList(
  db: Db,
  request: InspectionListRequest,
  cursor: Cursor | null,
  // The listers' shared signature; unread takes no clock (chatUnreadStarts.ts).
  _now: number,
  inbox: InboxFilter | null,
): InspectionPage {
  const accountId = listableAccount(db, request, 'gmail');
  if (accountId === null) return emptyPage();
  // Gmail's own unread label, unless the user opened or re-marked it in Brief (recordReadState.ts).
  const rows = db
    .prepare(
      `SELECT m.record_id id,m.normalized_title title,coalesce(m.normalized_preview,'') preview,m.timestamp,m.context,${UNREAD_SQL.gmail} unread FROM gmail_messages m
  WHERE ${listWhere('gmail', inbox)} AND ${currentRecordSql('m', '@account', inbox ? 'active' : 'retrieval')} ${after(cursor, 'm.timestamp', 'm.record_id')}
  ORDER BY coalesce(m.timestamp,${MIN_TIMESTAMP}) DESC,m.record_id DESC LIMIT ?`,
    )
    .all({ ...readStateParams(accountId, _now), ...inbox?.params }, ...afterArgs(cursor), request.limit + 1) as Array<
    Omit<Row, 'unread'> & { unread: number }
  >;
  // Each row names its sender (mailSenderLabel, recordContacts.ts).
  const ids = rows.slice(0, request.limit).map((r) => r.id);
  const senders = mailSenders(db, 'gmail_message_participants', ids),
    contacts = recordContacts(db, ids),
    own = ownAddressSet(db);
  return page(
    request,
    rows.map((r) => ({
      ...r,
      from: mailSenderLabel(contacts.get(r.id), senders.get(r.id)),
      who: mailRowPerson(contacts.get(r.id), senders.get(r.id), own),
      unread: r.unread === 1,
    })),
  );
}
function gmailDetail(db: Db, id: string, account: SourceAccount): GmailDetail {
  // Select only sanitized text and metadata: embedded attachment bytes stay in
  // the worker/repository path and never enter main's inspection response.
  const p = db
    .prepare(
      `SELECT timestamp,context,normalized_title title,normalized_body bodyMd,normalized_preview preview,
  body_format bodyFormat,normalized_status bodyStatus,deep_link deepLinkUri,message_id messageId,thread_id threadId,sent_at sentAt,received_at receivedAt,provider_revision providerRevision
  FROM gmail_messages WHERE record_id=?`,
    )
    .get(id) as
    | (Pick<
        GmailDetail,
        'timestamp' | 'context' | 'title' | 'bodyMd' | 'preview' | 'bodyFormat' | 'bodyStatus' | 'deepLinkUri'
      > & {
        messageId: string;
        threadId: string | null;
        sentAt: number | null;
        receivedAt: number | null;
        providerRevision: string | null;
      })
    | undefined;
  requireSource(p, 'source-registry-inconsistent');
  const record = getSourceRecord(db, id)!;
  const headers = db
    .prepare('SELECT name,value FROM gmail_message_headers WHERE record_id=? ORDER BY ordinal')
    .all(id) as Array<{ name: string; value: string }>;
  const participants = db
    .prepare(
      "SELECT role,coalesce(name,'') name,value address FROM gmail_message_participants WHERE record_id=? ORDER BY ordinal",
    )
    .all(id) as MailParticipant[];
  const labels = db
    .prepare('SELECT label FROM gmail_message_labels WHERE record_id=? ORDER BY label')
    .all(id) as Array<{ label: string }>;
  const attachments = db
    .prepare(
      `SELECT a.id,CASE WHEN a.body_format IS NOT NULL THEN 'Message body (' || a.body_format || ')' ELSE a.filename END filename,a.mime_type mimeType,a.declared_size size,d.byte_count bytes,
       CASE WHEN (d.state='pending' AND d.requested_at IS NULL AND NOT ${mailBodyOrInlineSql} AND (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=${automaticDownloadLimitBytesFor('gmail')})) OR (d.state='failed' AND d.error_code='attachment-auto-size-limit') THEN 'on-demand' ELSE d.state END state,d.error_code error
  FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id=? ORDER BY a.part_key`,
    )
    .all(id) as MailAttachment[];
  const contacts = contactsOfRecord(db, id);
  const parts = db
    .prepare(
      'SELECT part_key,provider_id,filename,mime_type,disposition,content_id FROM gmail_attachments WHERE record_id=? ORDER BY part_key',
    )
    .all(id) as Array<{
    part_key: string;
    provider_id: string | null;
    filename: string;
    mime_type: string;
    disposition: string | null;
    content_id: string | null;
  }>;
  return {
    id,
    source: 'gmail',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    accountAddress: clean(account.account_key),
    timestamp: p.timestamp,
    context: p.context,
    title: p.title,
    preview: p.preview,
    bodyMd: p.bodyMd,
    bodyFormat: p.bodyFormat,
    bodyStatus: p.bodyStatus,
    deepLinkUri: p.deepLinkUri,
    participants: participants.map((a) => ({
      role: a.role,
      name: clean(a.name),
      address: clean(a.address),
      contact: contacts.contactOf(a.address),
      shared: contacts.sharedOf(a.address) ?? undefined,
    })),
    labels: labels.map((x) => clean(x.label)),
    attachments: attachments.map(normalizeInspectionFile),
    enabled: !!getSourceConnection(db, account.id).enabled,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Message ID', value: p.messageId },
      { label: 'Thread ID', value: p.threadId ?? 'Not recorded' },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Provider revision', value: p.providerRevision ?? 'Not recorded' },
      { label: 'Sent', value: iso(p.sentAt) },
      { label: 'Received', value: iso(p.receivedAt) },
      ...headers.map((h) => ({ label: clean(h.name), value: clean(h.value) })),
      ...parts.flatMap((a) => [
        {
          label: `MIME part ${clean(a.part_key)}`,
          value: clean([a.filename, a.mime_type, a.disposition, a.content_id].filter(Boolean).join(' · ')),
        },
        { label: 'Attachment provider ID', value: a.provider_id ?? 'Embedded bytes' },
      ]),
    ],
  };
}

// ─── iMessage ─────────────────────────────────────────────────────────────
export function imessageSummaries(db: Db): InspectionSummary[] {
  const accounts = imessageAccounts(db);
  const empty = {
    count: 0,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
    storedAttachments: 0,
    unavailableAttachments: 0,
  };
  if (!accounts.length) {
    return [
      {
        source: 'imessage',
        accountId: null,
        label: 'Messages',
        enabled: false,
        phase: 'not-imported',
        lastSuccess: null,
        lowerBound: null,
        ...empty,
      },
    ];
  }
  return accounts.map((account) => {
    const connection = getSourceConnection(db, account.id);
    // Current messages only, as every source's summary counts them: a record whose Delete from Brief was accepted is
    // not counted while its typed row waits for the purge's records phase, and retained history is counted apart
    // (currentRecordSql active; `deletedAtSourceCount`).
    const count = (
      stmt(
        db,
        `SELECT count(*) n FROM imessage_messages m WHERE m.account_id=? AND ${currentRecordSql('m', '?', 'active')}`,
      ).get(account.id, account.id) as { n: number }
    ).n;
    const files = db
      .prepare(
        `SELECT coalesce(sum(state='copying' OR (state='pending' AND (requested_at IS NOT NULL OR EXISTS(SELECT 1 FROM imessage_attachments a WHERE a.id=imessage_attachment_copies.attachment_id AND a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<${automaticDownloadLimitBytesFor('imessage')})))),0) pendingAttachments,coalesce(sum(state IN ('failed','missing') AND coalesce(error_code,'')<>'attachment-auto-size-limit'),0) failedAttachments,
   coalesce(sum(state='copied'),0) storedAttachments,coalesce(sum(state='unavailable'),0) unavailableAttachments FROM imessage_attachment_copies WHERE account_id=?`,
      )
      .get(account.id) as {
      pendingAttachments: number;
      failedAttachments: number;
      storedAttachments: number;
      unavailableAttachments: number;
    };
    const cut = db
      .prepare(
        'SELECT phase,last_success_at lastSuccess,lower_bound lowerBound,cleanup_error cleanupError FROM imessage_cutover_state WHERE account_id=?',
      )
      .get(account.id) as
      { phase: string; lastSuccess: number | null; lowerBound: number | null; cleanupError: string | null } | undefined;
    const hidden = phaseHidden(connection.phase);
    return {
      source: 'imessage' as const,
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      enabled: !!connection.enabled,
      ...(hidden ? empty : { count, pendingBodies: 0, ...files }),
      phase: hidden ? 'cleanup-pending' : (cut?.phase ?? 'not-imported'),
      lastSuccess: cut?.lastSuccess ?? null,
      lowerBound: cut?.lowerBound ?? null,
      cleanupError: cut?.cleanupError ?? null,
      // The current failure of the sync status, for the chat notice's words (make-source-imports-resilient 15.4).
      failureCode: connection.enabled ? (sourceSyncBase(db, Date.now(), account.id)[0]?.errorCode ?? null) : null,
    };
  });
}
function imessageList(
  db: Db,
  request: InspectionListRequest,
  cursor: Cursor | null,
  // The listers' shared signature; unread takes no clock (chatUnreadStarts.ts).
  _now: number,
  inbox: InboxFilter | null,
): InspectionPage {
  const accountId = listableAccount(db, request, 'imessage');
  if (accountId === null) return emptyPage();
  // Messages reports no read state: a received message at or after the account's fixed unread start is unread until
  // opened (recordReadState.ts, chatUnreadStarts.ts).
  const rows = db
    .prepare(
      `SELECT m.record_id id,m.normalized_title title,coalesce(m.normalized_preview,'') preview,m.timestamp,m.context,m.direction,
  coalesce(nullif(c.display_name,''),c.identifier,m.chat_guid) label,c.display_name chatName,c.is_group isGroup,${UNREAD_SQL.imessage} unread
  FROM imessage_messages m LEFT JOIN imessage_chats c ON c.account_id=m.account_id AND c.chat_guid=m.chat_guid
  WHERE ${listWhere('imessage', inbox)} AND ${currentRecordSql('m', '@account', inbox ? 'active' : 'retrieval')} ${after(cursor, 'm.timestamp', 'm.record_id')}
  ORDER BY m.timestamp DESC,m.record_id DESC LIMIT ?`,
    )
    .all({ ...readStateParams(accountId, _now), ...inbox?.params }, ...afterArgs(cursor), request.limit + 1) as Array<
    Omit<Row, 'unread'> & { chatName: string | null; isGroup: number | null; unread: number }
  >;
  // A chat is named by its people's Contacts, never by a raw handle (recordContacts.ts).
  const contacts = recordContacts(
    db,
    rows.slice(0, request.limit).map((r) => r.id),
  );
  return page(
    request,
    rows.map(({ chatName, isGroup, ...r }) => {
      const kind = isGroup === 1 ? 'group' : ('direct' as const);
      const label = chatLabel(contacts.get(r.id), { kind, name: chatName }, r.label ?? null);
      return {
        ...r,
        label,
        who: rowPerson(contacts.get(r.id), { chat: { kind, name: label } }),
        unread: r.unread === 1,
      };
    }),
  );
}
function imessageDetail(db: Db, id: string, account: SourceAccount): ImessageDetail {
  const m = db
    .prepare(
      `SELECT timestamp,context,normalized_title title,normalized_body bodyMd,normalized_preview preview,body_format bodyFormat,
  normalized_status bodyStatus,guid,row_id rowId,chat_guid chatGuid,direction,service,receiving_handle receivingHandle,reply_to_guid replyTo
  FROM imessage_messages WHERE record_id=?`,
    )
    .get(id) as
    | (Pick<ImessageDetail, 'timestamp' | 'context' | 'title' | 'bodyMd' | 'preview' | 'bodyFormat' | 'bodyStatus'> & {
        guid: string;
        rowId: number;
        chatGuid: string;
        direction: 'incoming' | 'outgoing';
        service: string;
        receivingHandle: string | null;
        replyTo: string | null;
      })
    | undefined;
  requireSource(m, 'source-registry-inconsistent');
  const record = getSourceRecord(db, id)!;
  const chat = db
    .prepare(
      'SELECT display_name name,identifier,is_group isGroup,service FROM imessage_chats WHERE account_id=? AND chat_guid=?',
    )
    .get(account.id, m.chatGuid) as { name: string; identifier: string; isGroup: number; service: string } | undefined;
  const parties = db
    .prepare(
      'SELECT role,is_self self,handle,value FROM imessage_message_participants WHERE record_id=? ORDER BY ordinal',
    )
    .all(id) as Array<{ role: 'sender' | 'to'; self: number; handle: string | null; value: string | null }>;
  const reactions = db
    .prepare(
      'SELECT emoji,type,sender_handle sender,direction,created_at timestamp FROM imessage_reactions WHERE record_id=? ORDER BY ordinal',
    )
    .all(id) as Array<{
    emoji: string;
    type: string;
    sender: string | null;
    direction: 'incoming' | 'outgoing';
    timestamp: number;
  }>;
  const attachments = db
    .prepare(
      `SELECT a.id,coalesce(nullif(a.transfer_name,''),a.filename) filename,coalesce(a.mime_type,a.uti,'') mimeType,a.declared_size size,c.byte_count bytes,
       CASE WHEN (c.state='pending' AND c.requested_at IS NULL AND (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=${automaticDownloadLimitBytesFor('imessage')})) OR (c.state='failed' AND c.error_code='attachment-auto-size-limit') THEN 'on-demand' ELSE c.state END state,c.error_code error
  FROM imessage_attachments a JOIN imessage_attachment_copies c ON c.attachment_id=a.id WHERE a.record_id=? ORDER BY a.ordinal`,
    )
    .all(id) as MessageAttachment[];
  const contacts = contactsOfRecord(db, id);
  const shown = (handle: string, value: string) =>
    handle === value ? clean(handle) : `${clean(handle)} (${clean(value)})`;
  // Sender and recipients as stored per message; the user's address is the receiving handle, if reported.
  const participants = parties.map((x) => ({
    role: x.role,
    self: x.self === 1,
    address: x.handle === null ? '' : shown(x.handle, x.value ?? x.handle),
    contact: x.self === 1 ? null : contacts.contactOf(x.value, x.handle),
    shared: x.self === 1 ? undefined : (contacts.sharedOf(x.value, x.handle) ?? undefined),
  }));
  return {
    id,
    source: 'imessage',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    timestamp: m.timestamp,
    context: m.context,
    title: m.title,
    preview: m.preview,
    bodyMd: m.bodyMd,
    bodyFormat: m.bodyFormat,
    bodyStatus: m.bodyStatus,
    direction: m.direction,
    replyTo: m.replyTo,
    participants,
    chat: chat
      ? {
          name: clean(chat.name),
          identifier: clean(chat.identifier),
          isGroup: chat.isGroup === 1,
          service: clean(chat.service),
          receivingHandle: m.receivingHandle === null ? null : clean(m.receivingHandle),
          contact: chat.isGroup === 1 ? null : directCounterpart(contacts.parties),
        }
      : null,
    reactions: reactions.map((r) => ({
      emoji: clean(r.emoji),
      type: clean(r.type),
      sender: r.sender === null ? 'Me' : clean(r.sender),
      contact: r.sender === null ? null : (contacts.contactOf(r.sender) ?? contactByIdentity(db, r.sender)),
      direction: r.direction,
      timestamp: r.timestamp,
    })),
    attachments: attachments.map(normalizeInspectionFile),
    enabled: !!getSourceConnection(db, account.id).enabled,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Message GUID', value: m.guid },
      { label: 'Row number', value: String(m.rowId) },
      { label: 'Chat GUID', value: clean(m.chatGuid) },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Service', value: clean(m.service) },
      { label: 'Sent', value: iso(m.timestamp) },
      { label: 'Reply to', value: m.replyTo ?? 'Not recorded' },
      { label: 'Edit and unsend', value: 'Not reported by imsg 0.8.1' },
    ],
  };
}

// ─── Public entry points ───────────────────────────────────────────────────
/**
 * The sources whose Content list holds back some retained rows: their deleted-at-source count is limited the same way
 * (over the lifecycle row's `l.record_id`). Outlook lists only messages in folders Brief holds. Apple Mail's
 * unknown-date exclusion needs nothing here: acquisition never stores those messages, so none can be retained.
 */
const DELETED_AT_SOURCE_SHOWN: Partial<Record<InspectionSummary['source'], string>> = {
  'outlook-mail': `EXISTS(SELECT 1 FROM outlook_mail_messages m WHERE m.record_id=l.record_id AND ${OUTLOOK_HELD_SQL})`,
};

/**
 * Every source's Content summaries. `count` stays the current records; records retained Deleted at source are counted
 * apart (`deletedAtSourceCount`, content-inspection "Source lists reflect stored data"), read from their lifecycle rows
 * (migration 079's partial state index), never from a walk of the account's rows.
 */
export function inspectionSummaries(db: Db, now: number = Date.now()): InspectionSummary[] {
  return sourceSummaries(db, now).map((summary) => {
    if (summary.accountId === null || phaseHidden(getSourceConnection(db, summary.accountId).phase)) return summary;
    const n = deletedAtSourceCount(db, summary.accountId, DELETED_AT_SOURCE_SHOWN[summary.source]);
    return n ? { ...summary, deletedAtSourceCount: n } : summary;
  });
}
function sourceSummaries(db: Db, now: number): InspectionSummary[] {
  return INSPECTION_SOURCES.flatMap((source) => {
    switch (source) {
      case 'gmail':
        return gmailSummaries(db);
      case 'apple-mail':
        return appleMailSummaries(db);
      case 'google-calendar':
        return googleCalendarSummaries(db);
      case 'google-drive':
        return googleDriveSummaries(db);
      case 'imessage':
        return imessageSummaries(db);
      case 'apple-calendar':
        return appleCalendarSummaries(db);
      case 'whatsapp':
        return whatsappSummaries(db);
      case 'obsidian':
        return obsidianSummaries(db);
      case 'slack':
        return slackSummaries(db, now);
      case 'apple-notes':
        return appleNotesSummaries(db);
      case 'outlook-mail':
        return outlookMailSummaries(db);
      case 'teams':
        return teamsSummaries(db);
      default:
        return assertNever(source);
    }
  });
}
/**
 * One page of a source's Content, each row retained Deleted at source carrying its lifecycle (`sourceStatus`). Content
 * lists show retained history (`currentRecordSql` 'retrieval'); Inbox lists stay current-only.
 */
function listContent(db: Db, request: InspectionListRequest, now: number, inbox: InboxFilter | null): InspectionPage {
  const page = listSourceContent(db, request, now, inbox);
  const statuses = deletedAtSourceStatuses(
    db,
    page.rows.map((row) => row.id),
  );
  if (!statuses.size) return page;
  return {
    ...page,
    rows: page.rows.map((row) => {
      const sourceStatus = statuses.get(row.id);
      return sourceStatus ? { ...row, sourceStatus } : row;
    }),
  };
}
function listSourceContent(
  db: Db,
  request: InspectionListRequest,
  now: number,
  inbox: InboxFilter | null,
): InspectionPage {
  requireSource(request && INSPECTION_SOURCES.includes(request.source), 'invalid-inspection-source');
  requireSource(Number.isInteger(request.limit) && request.limit > 0 && request.limit <= MAX_LIMIT, 'invalid-limit');
  requireSource(request.accountId === undefined || typeof request.accountId === 'string', 'invalid-account');
  requireSource(request.cursor === undefined || typeof request.cursor === 'string', 'invalid-cursor');
  const cursor = request.cursor === undefined ? null : decodeCursor(request.cursor);
  if (cursor)
    requireSource(
      encodeCursor(cursor.timestamp, cursor.id) === request.cursor && Number.isSafeInteger(cursor.timestamp),
      'invalid-cursor',
    );
  switch (request.source) {
    case 'apple-mail':
      return listAppleMailContent(db, request, now, inbox);
    case 'google-calendar':
      return listGoogleCalendarContent(db, request);
    case 'google-drive':
      return listGoogleDriveContent(db, request);
    case 'apple-calendar':
      return listAppleCalendarContent(db, request);
    case 'apple-notes':
      return listAppleNotesContent(db, request);
    case 'whatsapp':
      return listWhatsappContent(db, request, now, inbox);
    case 'obsidian':
      return listObsidianContent(db, request);
    case 'slack':
      return listSlackContent(db, request, now, inbox);
    case 'gmail':
      return gmailList(db, request, cursor, now, inbox);
    case 'imessage':
      return imessageList(db, request, cursor, now, inbox);
    case 'outlook-mail':
      return listOutlookMailContent(db, request, now, inbox);
    case 'teams':
      return listTeamsContent(db, request, now, inbox);
    default:
      return assertNever(request.source);
  }
}
export function listInspectedContent(db: Db, request: InspectionListRequest, now: number = Date.now()): InspectionPage {
  return listContent(db, request, now, null);
}

/** A single source owns its cursor and tie order. Aggregate streams use the source record timestamp and ID. */
function accountRecordPage(
  db: Db,
  members: readonly { source: InspectionSource; accountId: string }[],
  limit: number,
  cursors: Record<string, string>,
) {
  const only = members.length === 1 ? members[0] : undefined;
  if (only) {
    const id = `${only.source}:${only.accountId}`;
    const cursor = cursors[id];
    const page = listContent(
      db,
      { source: only.source, accountId: only.accountId, limit, ...(cursor ? { cursor } : {}) },
      Date.now(),
      null,
    );
    return { rows: page.rows, cursors: page.nextCursor ? { [id]: page.nextCursor } : null };
  }
  const streams = members.map((member) => {
    const id = `${member.source}:${member.accountId}`;
    const page = listContent(
      db,
      {
        source: member.source,
        accountId: member.accountId,
        limit: limit + 1,
        ...(cursors[id] ? { cursor: cursors[id] } : {}),
      },
      Date.now(),
      null,
    );
    return { id, rows: page.rows, more: page.nextCursor !== null };
  });
  const sorted = streams
    .flatMap((stream) => stream.rows.map((row) => ({ stream, row })))
    .sort(
      (a, b) =>
        (b.row.timestamp ?? MIN_TIMESTAMP) - (a.row.timestamp ?? MIN_TIMESTAMP) ||
        (a.row.source < b.row.source ? -1 : a.row.source > b.row.source ? 1 : 0) ||
        Buffer.compare(Buffer.from(b.row.id), Buffer.from(a.row.id)),
    );
  const chosen = sorted.slice(0, limit);
  const next = { ...cursors };
  for (const { stream, row } of chosen) next[stream.id] = encodeCursor(row.timestamp ?? MIN_TIMESTAMP, row.id);
  const hasMore = sorted.length > chosen.length || streams.some((stream) => stream.more);
  return { rows: chosen.map(({ row }) => row), cursors: hasMore ? next : null };
}

function storedContentAccounts(db: Db) {
  return db.prepare('SELECT id accountId, source, account_key accountKey, label FROM source_accounts').all() as {
    accountId: string;
    source: import('../../shared/web/sourceDescriptors').SourceKind;
    accountKey: string;
    label: string | null;
  }[];
}

const ISSUE_BODY_TABLES: Partial<Record<InspectionSource, string>> = {
  gmail: 'gmail_messages',
  'apple-mail': 'apple_mail_messages',
  'outlook-mail': 'outlook_mail_messages',
  imessage: 'imessage_messages',
  whatsapp: 'whatsapp_messages',
  slack: 'slack_messages',
  'google-calendar': 'google_calendar_events',
  'apple-calendar': 'apple_calendar_events',
  'apple-notes': 'apple_notes_notes',
  obsidian: 'obsidian_notes',
};
const ISSUE_MEDIA_TABLES: Partial<Record<InspectionSource, { files: string; transfers: string; transferKey: string }>> =
  {
    gmail: { files: 'gmail_attachments', transfers: 'gmail_attachment_downloads', transferKey: 'attachment_id' },
    'apple-mail': {
      files: 'apple_mail_attachments',
      transfers: 'apple_mail_attachment_downloads',
      transferKey: 'attachment_id',
    },
    'outlook-mail': {
      files: 'outlook_mail_attachments',
      transfers: 'outlook_mail_attachment_downloads',
      transferKey: 'attachment_id',
    },
    imessage: { files: 'imessage_attachments', transfers: 'imessage_attachment_copies', transferKey: 'attachment_id' },
    whatsapp: {
      files: 'whatsapp_attachments',
      transfers: 'whatsapp_attachment_downloads',
      transferKey: 'attachment_id',
    },
    slack: { files: 'slack_attachments', transfers: 'slack_attachment_downloads', transferKey: 'attachment_id' },
  };

function accountIssuePage(
  db: Db,
  members: readonly { source: InspectionSource; accountId: string }[],
  limit: number,
  cursor: string | undefined,
  identity: string,
): AccountContentResult['issues'] {
  if (!members.length) return { rows: [], total: 0, nextCursor: null };
  let offset = 0;
  if (cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
        identity?: string;
        offset?: number;
      };
      requireSource(
        decoded.identity === identity && Number.isSafeInteger(decoded.offset) && decoded.offset! >= 0,
        'invalid-cursor',
      );
      offset = decoded.offset!;
    } catch {
      throw new Error('invalid-cursor');
    }
  }
  const membersWithBody = members.filter((member) => ISSUE_BODY_TABLES[member.source]);
  if (!membersWithBody.length) return { rows: [], total: 0, nextCursor: null };
  const selects = membersWithBody.map(({ source }) => {
    const table = ISSUE_BODY_TABLES[source]!;
    const media = ISSUE_MEDIA_TABLES[source];
    const mediaWhere = media
      ? `FROM ${media.files} a JOIN ${media.transfers} d ON d.${media.transferKey}=a.id
          WHERE a.record_id=m.record_id AND d.state IN ('failed','missing','unavailable')
            AND coalesce(d.error_code,'')<>'attachment-auto-size-limit'`
      : null;
    const mediaSql = mediaWhere ? `(SELECT count(*) ${mediaWhere})` : '0';
    const codeSql = mediaWhere ? `(SELECT CASE WHEN count(*)=1 THEN max(d.error_code) END ${mediaWhere})` : 'NULL';
    const attemptSql = mediaWhere ? `(SELECT max(d.updated_at) ${mediaWhere})` : 'NULL';
    return `SELECT m.record_id recordId, '${source}' source, m.body_status bodyStatus,
      m.title title, m.preview preview, m.timestamp timestamp,
      ${mediaSql} mediaUnavailableCount, ${attemptSql} lastAttempt, ${codeSql} mediaFailureCode
      FROM ${table} m JOIN source_records r ON r.id=m.record_id
      WHERE r.account_id=? AND (r.state='live' OR EXISTS(SELECT 1 FROM source_record_lifecycle sl
        WHERE sl.record_id=r.id AND sl.state IN ('deleted-at-source','access-lost') AND sl.current_version_id IS NOT NULL))
        AND (m.body_status IN ('failed','partial','encrypted') OR ${mediaSql}>0)`;
  });
  const sql = selects.join(' UNION ALL ');
  const args = membersWithBody.map((member) => member.accountId);
  const total = (db.prepare(`SELECT count(*) n FROM (${sql})`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT recordId, source, bodyStatus, title, preview, timestamp, mediaUnavailableCount, lastAttempt,mediaFailureCode FROM (${sql})
    ORDER BY coalesce(timestamp,-8640000000000001) DESC, source, recordId COLLATE BINARY DESC LIMIT ? OFFSET ?`,
    )
    .all(...args, limit, offset) as Array<{
    recordId: string;
    source: InspectionSource;
    bodyStatus: AccountContentResult['issues']['rows'][number]['bodyStatus'];
    mediaUnavailableCount: number;
    mediaFailureCode: string | null;
    lastAttempt: number | null;
    title: string | null;
    preview: string | null;
    timestamp: number | null;
  }>;
  return {
    rows: rows.map((row) => ({
      ...row,
      mediaFailureCode: isFailureCode(row.mediaFailureCode) ? row.mediaFailureCode : null,
    })),
    total,
    nextCursor:
      offset + rows.length < total
        ? Buffer.from(JSON.stringify({ identity, offset: offset + rows.length })).toString('base64url')
        : null,
  };
}

function accountRecordCursors(cursor: string | undefined, identity: string): Record<string, string> {
  if (!cursor) return {};
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      identity?: string;
      cursors?: Record<string, string>;
    };
    requireSource(
      decoded.identity === identity && decoded.cursors && typeof decoded.cursors === 'object',
      'invalid-cursor',
    );
    return decoded.cursors;
  } catch {
    throw new Error('invalid-cursor');
  }
}

/** Resolve current membership before every scoped read; never trust a URL or held renderer summary. */
export function readAccountContent(db: Db, request: AccountContentRequest): AccountContentResult {
  requireSource(Number.isInteger(request.limit) && request.limit > 0 && request.limit <= 50, 'invalid-limit');
  const empty: AccountContentResult = {
    state: 'missing',
    accounts: [],
    members: [],
    sources: [],
    cards: [],
    summaries: [],
    total: 0,
    page: { rows: [], nextCursor: null },
    issues: { rows: [], total: 0, nextCursor: null },
  };
  const rows = storedContentAccounts(db);
  const found = resolveAccountGroupMembers(rows, request.brand, request.key)?.sort(
    (a, b) =>
      (a.source < b.source ? -1 : a.source > b.source ? 1 : 0) ||
      (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0),
  );
  if (!found) return empty;
  const inMode = accountsInMode(db);
  const accounts = [
    ...new Map(
      rows
        .filter(
          (row) =>
            SOURCE_DESCRIPTORS[row.source]?.brand === request.brand &&
            (inMode?.has(row.accountId) ?? true) &&
            !phaseHidden(getSourceConnection(db, row.accountId).phase),
        )
        .map((row) => {
          const key = accountGroupKey(request.brand, row.source, row.accountKey, row.accountId);
          return [key, { key, label: row.label || row.accountKey || row.source }] as const;
        }),
    ).values(),
  ];
  const inModeMembers = found.filter((row) => inMode?.has(row.accountId) ?? true);
  if (!inModeMembers.length) return { ...empty, state: 'outside-mode' };
  const members = inModeMembers.filter((row) => !phaseHidden(getSourceConnection(db, row.accountId).phase));
  if (!members.length) return { ...empty, state: 'pending-removal' };
  const sources = members
    .map((row) => row.source)
    .filter((source): source is InspectionSource => INSPECTION_SOURCES.includes(source as InspectionSource));
  const cards = members
    .filter((row): row is typeof row & { source: (typeof CARD_SOURCES)[number] } =>
      CARD_SOURCES.includes(row.source as (typeof CARD_SOURCES)[number]),
    )
    .map(({ source, accountId }) => ({ source, accountId }));
  const scopedCount = db.prepare(`SELECT count(*) n FROM source_records r WHERE r.account_id=? AND r.kind=?
    AND (r.state='live' OR EXISTS(SELECT 1 FROM source_record_lifecycle sl WHERE sl.record_id=r.id
      AND sl.state IN ('deleted-at-source','access-lost') AND sl.current_version_id IS NOT NULL))`);
  const summaries = members
    .filter((row): row is typeof row & { source: InspectionSource } =>
      INSPECTION_SOURCES.includes(row.source as InspectionSource),
    )
    .map((row) => {
      const sync = sourceSyncBase(db, Date.now(), row.accountId)[0];
      const connection = getSourceConnection(db, row.accountId);
      return {
        source: row.source,
        accountId: row.accountId,
        label: clean(row.label ?? row.accountKey),
        count: (scopedCount.get(row.accountId, row.source) as { n: number }).n,
        enabled: Boolean(connection.enabled),
        phase: connection.phase === 'idle' ? (sync?.status ?? 'idle') : connection.phase,
        lastSuccess: sync?.lastSuccessAt ?? null,
        errorCode: sync?.errorCode ?? null,
      };
    });
  const eligible = members.filter(
    (row): row is typeof row & { source: InspectionSource } =>
      INSPECTION_SOURCES.includes(row.source as InspectionSource) &&
      (request.source === undefined || request.source === 'all' || request.source === row.source),
  );
  const identity = JSON.stringify([
    request.brand,
    request.key,
    request.source ?? 'all',
    getAccountMode(db),
    eligible.map((row) => [row.source, row.accountId, getSourceConnection(db, row.accountId).generation]),
  ]);
  const cursors = accountRecordCursors(request.cursor, identity);
  const page = accountRecordPage(db, eligible, request.limit, cursors);
  return {
    state:
      summaries.some((summary) => summary.count > 0) &&
      members.every((member) => !getSourceConnection(db, member.accountId).enabled)
        ? 'retained'
        : 'available',
    accounts,
    members: members.map(({ source, accountId }) => ({ source, accountId })),
    sources,
    cards,
    summaries,
    total: summaries
      .filter((row) => eligible.some((member) => member.source === row.source && member.accountId === row.accountId))
      .reduce((sum, row) => sum + row.count, 0),
    page: {
      rows: page.rows,
      nextCursor: page.cursors
        ? Buffer.from(JSON.stringify({ identity, cursors: page.cursors })).toString('base64url')
        : null,
    },
    issues: accountIssuePage(db, eligible, request.limit, request.issueCursor, identity),
  };
}
/** Internal bounded walk; merged Inbox owns the outer cursor scope and decorates only rows it keeps. */
export function listInboxSourceRows(
  db: Db,
  request: InboxSourceListRequest,
  now: number = Date.now(),
  decorate = true,
): InspectionPage {
  requireSource(request && isInboxSource(request.source), 'invalid-inbox-source');
  requireSource(request.unread === undefined || typeof request.unread === 'boolean', 'invalid-inbox-filter');
  requireSource(
    request.mode === undefined || request.mode === 'standard' || request.mode === 'prioritized',
    'invalid-inbox-mode',
  );
  requireSource(
    request.bucket === undefined ||
      (request.mode === 'prioritized' &&
        (request.bucket === 'attention' || request.bucket === 'caught-up' || request.bucket === 'muted')),
    'invalid-inbox-bucket',
  );
  requireSource(request.mode !== 'prioritized' || request.limit <= 50, 'invalid-limit');
  const prioritized = request.mode === 'prioritized';
  const result = listContent(
    db,
    request,
    now,
    prioritized
      ? prioritizedFilter(db, request.source, request.bucket ?? 'attention', request.unread === true, now)
      : { unread: request.unread === true },
  );
  return prioritized && decorate ? { ...result, rows: decorateAttentionRows(db, result.rows, now) } : result;
}
export function listInboxSource(db: Db, request: InboxSourceListRequest, now: number = Date.now()): InspectionPage {
  return db.transaction(() => {
    if (request.mode !== 'prioritized') return listInboxSourceRows(db, request, now);
    const cursor = unwrapAttentionCursor(db, request, now);
    const raw = { ...request };
    delete raw.cursor;
    if (cursor !== undefined) raw.cursor = cursor;
    const result = listInboxSourceRows(db, raw, now);
    return { ...result, nextCursor: wrapAttentionCursor(db, request, result.nextCursor, now) };
  })();
}
/**
 * A record's Content detail. A record retained Deleted at source stays readable (content-inspection) and carries its
 * lifecycle (`sourceStatus`); a purged or otherwise tombstoned record does not.
 */
export function inspectContent(
  db: Db,
  id: string,
  options?: { includeRetainedSlack?: boolean; scope?: Pick<AccountContentRequest, 'brand' | 'key' | 'source'> },
): InspectionDetail | null {
  if (options?.scope) {
    const scope = options.scope;
    const record = getSourceRecord(db, id);
    if (!record || (scope.source && scope.source !== 'all' && record.kind !== scope.source)) return null;
    const group = resolveAccountGroupMembers(storedContentAccounts(db), scope.brand, scope.key);
    if (
      !group?.some((member) => member.accountId === record.account_id) ||
      phaseHidden(getSourceConnection(db, record.account_id).phase) ||
      accountsInMode(db)?.has(record.account_id) === false
    )
      return null;
  }
  const detail = inspectSourceContent(db, id, options?.includeRetainedSlack === true);
  if (!detail) return null;
  const sourceStatus = deletedAtSourceStatuses(db, [id]).get(id) ?? accessLostStatus(db, id);
  return sourceStatus ? { ...detail, sourceStatus } : detail;
}
function inspectSourceContent(db: Db, id: string, includeRetainedSlack: boolean): InspectionDetail | null {
  requireSource(typeof id === 'string' && id.length > 0, 'invalid-content-id');
  const record = getSourceRecord(db, id);
  if (record?.kind === 'apple-notes') return inspectAppleNotes(db, id);
  if (record?.kind === 'apple-mail') return inspectAppleMail(db, id);
  if (record?.kind === 'google-calendar') return inspectGoogleCalendar(db, id);
  if (record?.kind === 'google-drive') return inspectGoogleDrive(db, id);
  if (record?.kind === 'apple-calendar') return inspectAppleCalendar(db, id);
  if (record?.kind === 'whatsapp') return inspectWhatsapp(db, id);
  if (record?.kind === 'obsidian') return inspectObsidian(db, id);
  if (record?.kind === 'slack') return inspectSlack(db, id, includeRetainedSlack);
  if (record?.kind === 'teams') return inspectTeams(db, id);
  if (record?.kind === 'gmail' || record?.kind === 'imessage' || record?.kind === 'outlook-mail') {
    if (!isContentBrowsable(db, record) || deleting(db, record.account_id)) return null;
    const account = getSourceAccount(db, record.account_id);
    if (record.kind === 'outlook-mail') return inspectOutlookMail(db, id, account);
    return record.kind === 'gmail' ? gmailDetail(db, id, account) : imessageDetail(db, id, account);
  }
  return null;
}

/** Bounded native row hydration for grouped Inbox; reads headers/previews, not record bodies/files. */
export function inspectionRowsForIds(
  db: Db,
  source: import('../../shared/web/sourceInspection').InboxSource,
  accountId: string,
  ids: readonly string[],
  now = Date.now(),
): InspectionItem[] {
  requireSource(ids.length <= 50, 'invalid-limit');
  if (!ids.length) return [];
  return listContent(db, { source, accountId, limit: ids.length }, now, {
    unread: false,
    where: 'm.record_id IN (SELECT value FROM json_each(@selectedIds))',
    params: { selectedIds: JSON.stringify(ids) },
  }).rows;
}
