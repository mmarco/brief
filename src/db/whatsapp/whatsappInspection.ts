/**
 * Content's read of WhatsApp (add-whatsapp-source): account summaries, the
 * message list and one message's detail, from the whatsapp_* tables only.
 * Sanitized text through cleanText, no Contact joined, accounts whose
 * deletion is pending hidden. A deleted message (D89) lists and opens with
 * no text; nothing here can surface the helper's store path or session.
 */
import { reactionRequestsFor } from '../reactions/reactionRequests';
import { withReactionRequests } from '../reactions/reactionMerge';
import type { Db } from '../index';
/** The account's current messages (`currentRecordSql` active): a record Deleted from Brief is not counted. */
export function whatsappMessageCount(db: Db, accountId: string): number {
  return (
    stmt(
      db,
      `SELECT count(*) n FROM whatsapp_messages m WHERE m.account_id=? AND ${currentRecordSql('m', '?', 'active')}`,
    ).get(accountId, accountId) as { n: number }
  ).n;
}
import { stmt } from '../statements';
import { listWhere, type InboxFilter } from '../inbox/inboxMembership';
import type {
  InspectionListRequest,
  InspectionPage,
  InspectionSummary,
  WhatsappAttachmentItem,
  WhatsappDetail,
} from '../../shared/web/sourceInspection';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { currentRecordSql, getSourceRecord } from '../source/sourceRecords';
import { retainedDeletedContent } from '../source/sourceVersions';
import { requireSource } from '../../source/contract';
import { whatsappAccountCoverage, whatsappAccounts, whatsappHistorySummary } from './whatsappAccounts';
import { decodeCursor } from '../_cursor';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';
import {
  chatLabel,
  contactByIdentity,
  contactsOfRecord,
  directCounterpart,
  recordContacts,
  rowPerson,
} from '../contacts/recordContacts';
import {
  normalizeInspectionFile,
  cleanText as clean,
  cleanTextOrNull,
  afterTimestampCursor as after,
  afterTimestampCursorArgs as afterArgs,
  emptyPage,
  listableAccount,
  pageOf,
  timestampCursorOf,
} from '../source/inspectionHelpers';

const iso = (ms: number | null): string => (ms === null ? 'Not recorded' : new Date(ms).toISOString());
const EMPTY = {
  count: 0,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  storedAttachments: 0,
  unavailableAttachments: 0,
};

export function whatsappSummaries(db: Db): InspectionSummary[] {
  const accounts = whatsappAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'whatsapp',
        accountId: null,
        label: 'WhatsApp',
        enabled: false,
        phase: 'not-imported',
        lastSuccess: null,
        lowerBound: null,
        ...EMPTY,
      },
    ];
  return accounts.map((account): InspectionSummary => {
    const connection = getSourceConnection(db, account.id);
    const hidden = phaseHidden(connection.phase);
    // Current messages only, as every source's summary counts them (currentRecordSql active).
    const count = whatsappMessageCount(db, account.id);
    const files = db
      .prepare(
        `SELECT coalesce(sum(state IN ('pending','downloading')),0) pendingAttachments,coalesce(sum(state IN ('failed','missing')),0) failedAttachments,
      coalesce(sum(state='downloaded'),0) storedAttachments,coalesce(sum(state='unavailable'),0) unavailableAttachments,coalesce(sum(state='on-demand'),0) onDemandAttachments
      FROM whatsapp_attachment_downloads WHERE account_id=?`,
      )
      .get(account.id) as {
      pendingAttachments: number;
      failedAttachments: number;
      storedAttachments: number;
      unavailableAttachments: number;
      onDemandAttachments: number;
    };
    const coverage = whatsappAccountCoverage(db, account.id);
    return {
      source: 'whatsapp',
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      enabled: !!connection.enabled,
      ...(hidden ? EMPTY : { count, pendingBodies: 0, ...files }),
      phase: hidden
        ? 'cleanup-pending'
        : coverage?.walk_completed_at
          ? 'complete'
          : coverage
            ? 'importing'
            : 'not-imported',
      lastSuccess: coverage?.last_success_at ?? null,
      lowerBound: coverage?.lower_bound ?? null,
      history: whatsappHistorySummary(db, account.id),
    };
  });
}

type Row = {
  id: string;
  title: string | null;
  preview: string;
  timestamp: number;
  context: 'personal' | 'work' | 'ambiguous';
  direction: 'incoming' | 'outgoing';
  label: string | null;
  kind: 'direct' | 'group' | null;
  deleted: number;
  unread: number;
};
export function listWhatsappContent(
  db: Db,
  request: InspectionListRequest,
  // The listers' shared signature; unread takes no clock (chatUnreadStarts.ts).
  _now: number = Date.now(),
  inbox: InboxFilter | null = null,
): InspectionPage {
  const accountId = listableAccount(db, request, 'whatsapp');
  if (accountId === null) return emptyPage();
  const cursor = request.cursor ? decodeCursor(request.cursor) : null;
  // WhatsApp reports no read state: a received message at or after the account's fixed unread start is unread until
  // opened (recordReadState.ts, chatUnreadStarts.ts).
  const rows = db
    .prepare(
      `SELECT m.record_id id,m.normalized_title title,coalesce(m.normalized_preview,'') preview,m.timestamp,m.context,m.direction,
    c.name label,c.kind,(m.deleted_at IS NOT NULL) deleted,${UNREAD_SQL.whatsapp} unread
    FROM whatsapp_messages m LEFT JOIN whatsapp_chats c ON c.account_id=m.account_id AND c.chat_jid=m.chat_jid
    WHERE ${listWhere('whatsapp', inbox)} AND ${currentRecordSql('m', '@account', inbox ? 'active' : 'retrieval')} ${after(cursor, 'm.timestamp', 'm.record_id')}
    ORDER BY m.timestamp DESC,m.record_id DESC LIMIT ?`,
    )
    .all({ ...readStateParams(accountId, _now), ...inbox?.params }, ...afterArgs(cursor), request.limit + 1) as Row[];
  const { items, nextCursor } = pageOf(rows, request.limit, timestampCursorOf);
  // A message deleted at source after retained versions existed lists with the text Brief kept (none before).
  const retained = retainedDeletedContent(
    db,
    items.filter((r) => r.deleted === 1).map((r) => r.id),
  );
  // A chat is named by its people's Contacts, never by a raw number (recordContacts.ts).
  const contacts = recordContacts(
    db,
    items.map((r) => r.id),
  );
  return {
    rows: items.map((r) => {
      const label = cleanTextOrNull(
        chatLabel(contacts.get(r.id), { kind: r.kind ?? 'direct', name: r.label }, r.label),
      );
      return {
        id: r.id,
        source: 'whatsapp' as const,
        accountId,
        title: cleanTextOrNull(retained.get(r.id)?.title ?? r.title),
        preview: r.deleted ? clean(retained.get(r.id)?.preview ?? '') : clean(r.preview),
        timestamp: r.timestamp,
        context: r.context,
        direction: r.direction,
        label,
        deleted: r.deleted === 1,
        who: rowPerson(contacts.get(r.id), { chat: { kind: r.kind ?? 'direct', name: label } }),
        unread: r.unread === 1,
      };
    }),
    nextCursor,
  };
}

export function inspectWhatsapp(db: Db, id: string): WhatsappDetail | null {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.kind !== 'whatsapp' ||
    record.state !== 'live' ||
    phaseHidden(getSourceConnection(db, record.account_id).phase)
  )
    return null;
  const account = getSourceAccount(db, record.account_id);
  const m = db
    .prepare(
      `SELECT timestamp,context,normalized_title title,normalized_body bodyMd,normalized_preview preview,body_format bodyFormat,normalized_status bodyStatus,
    chat_jid chatJid,message_id messageId,direction,quoted_message_id quotedId,forwarded,edited_at editedAt,deleted_at deletedAt,deletion_reason deletionReason
    FROM whatsapp_messages WHERE record_id=?`,
    )
    .get(id) as
    | (Pick<
        WhatsappDetail,
        | 'timestamp'
        | 'context'
        | 'title'
        | 'bodyMd'
        | 'preview'
        | 'bodyFormat'
        | 'bodyStatus'
        | 'direction'
        | 'editedAt'
      > & {
        chatJid: string;
        messageId: string;
        quotedId: string | null;
        forwarded: number;
        deletedAt: number | null;
        deletionReason: 'sender-deleted' | 'deleted-for-me' | 'deleted' | null;
      })
    | undefined;
  requireSource(m, 'source-registry-inconsistent');
  const chat = db
    .prepare('SELECT name,kind FROM whatsapp_chats WHERE account_id=? AND chat_jid=?')
    .get(account.id, m.chatJid) as { name: string; kind: 'direct' | 'group' } | undefined;
  const parties = db
    .prepare(
      'SELECT role,is_self self,name,value FROM whatsapp_message_participants WHERE record_id=? ORDER BY ordinal',
    )
    .all(id) as Array<{ role: 'sender' | 'to'; self: number; name: string | null; value: string }>;
  const contacts = contactsOfRecord(db, id);
  const deleted =
    m.deletedAt !== null && m.deletionReason !== null ? { at: m.deletedAt, reason: m.deletionReason } : null;
  // A message proven deleted at source after retained versions existed keeps its last acquired text, reactions and the
  // attachment facts Brief still holds (retain-deleted-source-records); one tombstoned before has nothing to show.
  const retained = deleted ? (retainedDeletedContent(db, [id]).get(id) ?? null) : null;
  const hidden = deleted !== null && retained === null;
  const reactions = hidden
    ? []
    : (db
        .prepare(
          'SELECT emoji,is_self self,name,value,created_at timestamp FROM whatsapp_reactions WHERE record_id=? ORDER BY ordinal',
        )
        .all(id) as Array<{ emoji: string; self: number; name: string | null; value: string; timestamp: number }>);
  const attachments = hidden
    ? []
    : (db
        .prepare(
          `SELECT a.id,a.media_type mediaType,coalesce(a.filename,'') filename,coalesce(a.mime_type,'') mimeType,a.declared_size size,d.byte_count bytes,d.state,d.error_code error
    FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id=? ORDER BY a.ordinal`,
        )
        .all(id) as WhatsappAttachmentItem[]);
  // The quoted message, when Brief holds it; a deleted one shows no text.
  const quoted =
    !hidden && m.quotedId
      ? (() => {
          const q = db
            .prepare(
              `SELECT q.record_id recordId,q.normalized_preview preview,q.deleted_at deletedAt,
      (SELECT CASE WHEN p.is_self=1 THEN 'Me' ELSE coalesce(p.name,p.value) END FROM whatsapp_message_participants p WHERE p.record_id=q.record_id AND p.role='sender') sender,
      (SELECT p.value FROM whatsapp_message_participants p WHERE p.record_id=q.record_id AND p.role='sender' AND p.is_self=0) senderValue
      FROM whatsapp_messages q WHERE q.account_id=? AND q.chat_jid=? AND q.message_id=?`,
            )
            .get(account.id, m.chatJid, m.quotedId) as
            | {
                recordId: string;
                preview: string;
                deletedAt: number | null;
                sender: string | null;
                senderValue: string | null;
              }
            | undefined;
          const senderContact = q?.senderValue ? contactsOfRecord(db, q.recordId).contactOf(q.senderValue) : null;
          return {
            messageId: m.quotedId,
            sender: q?.sender ? clean(q.sender) : null,
            senderAddress: q?.senderValue ? clean(q.senderValue) : null,
            senderContact,
            preview: q && q.deletedAt === null ? clean(q.preview) : null,
          };
        })()
      : null;
  const detail: WhatsappDetail = {
    id,
    source: 'whatsapp',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    timestamp: m.timestamp,
    context: m.context,
    title: retained ? retained.title : m.title,
    preview: retained ? retained.preview : deleted ? '' : m.preview,
    bodyMd: retained ? retained.body : deleted ? null : m.bodyMd,
    // A retained body is an earlier version of this message. The source writes all versions in one format.
    bodyFormat: m.bodyFormat,
    bodyStatus: retained ? retained.bodyStatus : m.bodyStatus,
    direction: m.direction,
    chat: chat
      ? {
          name: clean(chat.name),
          kind: chat.kind,
          contact: chat.kind === 'direct' ? directCounterpart(contacts.parties) : null,
        }
      : { name: '', kind: 'direct', contact: directCounterpart(contacts.parties) },
    participants: parties.map((x) => ({
      role: x.role,
      self: x.self === 1,
      name: x.self === 1 ? null : cleanTextOrNull(x.name),
      address: clean(x.value),
      contact: x.self === 1 ? null : contacts.contactOf(x.value),
      shared: x.self === 1 ? undefined : (contacts.sharedOf(x.value) ?? undefined),
    })),
    quoted,
    forwarded: m.forwarded === 1,
    editedAt: m.editedAt,
    deleted,
    reactions: reactions.map((r) => ({
      emoji: clean(r.emoji),
      sender: r.self === 1 ? 'Me' : clean(r.name ?? r.value),
      self: r.self === 1,
      contact: r.self === 1 ? null : (contacts.contactOf(r.value) ?? contactByIdentity(db, r.value)),
      timestamp: r.timestamp,
    })),
    attachments: attachments.map(normalizeInspectionFile),
    enabled: !!getSourceConnection(db, account.id).enabled,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Chat JID', value: clean(m.chatJid) },
      { label: 'Message ID', value: clean(m.messageId) },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Sent', value: iso(m.timestamp) },
      { label: 'Edited', value: iso(m.editedAt) },
      { label: 'Reply to', value: m.quotedId ?? 'Not recorded' },
    ],
  };
  // The user's unresolved and failed reaction requests (add-emoji-reactions-and-picker D2), as Chat shows them.
  return withReactionRequests(detail, reactionRequestsFor(db, [id]).get(id));
}

/** The emoji of every stored reaction of one WhatsApp message, as WhatsApp reported them. */
export function whatsappStoredReactionEmoji(db: Db, recordId: string): string[] {
  return db
    .prepare('SELECT DISTINCT emoji FROM whatsapp_reactions WHERE record_id=?')
    .pluck()
    .all(recordId) as string[];
}
