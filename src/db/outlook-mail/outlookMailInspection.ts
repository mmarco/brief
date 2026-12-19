/**
 * Outlook Mail in Content and Inbox (add-microsoft-outlook-mail): each account's summary (coverage), its cursor list
 * and a message's detail, read from the source tables only, so they work while the retrieval worker is down. Only
 * held messages are read (OUTLOOK_HELD_SQL): a message in Junk Email, Deleted Items or another folder Brief does not
 * hold is never a row and does not open. An account whose deletion is pending is hidden; a disconnected account whose
 * records were kept stays listed.
 */
import { outlookCopySql, outlookInlineImageSql } from '../source/mailAttachmentPolicy';
import type { Db } from '../index';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';
import { stmt } from '../statements';
import { listWhere, type InboxFilter } from '../inbox/inboxMembership';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';
import { ownAddressSet } from '../searchPlace';
import {
  contactsOfRecord,
  mailRowPerson,
  mailSenderLabel,
  mailSenders,
  recordContacts,
} from '../contacts/recordContacts';
import { decodeCursor } from '../_cursor';
import { getSourceConnection, phaseHidden, type SourceAccount } from '../source/sourceAccounts';
import { currentRecordSql, getSourceRecord } from '../source/sourceRecords';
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
  normalizeInspectionFile,
} from '../source/inspectionHelpers';
import type {
  InspectionListRequest,
  InspectionPage,
  InspectionItem,
  InspectionSummary,
  MailParticipant,
  OutlookMailDetail,
} from '../../shared/web/sourceInspection';
import { requireSource } from '../../source/contract';
import { OUTLOOK_HELD_SQL } from './outlookMail';
import { outlookMailAccounts } from './outlookMailAccounts';

const iso = (ms: number | null) => (ms === null ? 'Not recorded' : new Date(ms).toISOString());
/** At most this many held folder names in a summary; the count covers them all. */
export const HELD_FOLDER_NAMES = 20;

/** The folders Brief holds for the account: counted, and named by name. */
function heldFolders(db: Db, accountId: string): { count: number; names: string[] } {
  const count = (
    stmt(db, 'SELECT count(*) n FROM outlook_mail_folders WHERE account_id=? AND held=1').get(accountId) as {
      n: number;
    }
  ).n;
  const names = (
    stmt(
      db,
      'SELECT name FROM outlook_mail_folders WHERE account_id=? AND held=1 ORDER BY name COLLATE NOCASE,folder_id LIMIT ?',
    ).all(accountId, HELD_FOLDER_NAMES) as Array<{ name: string }>
  ).map((row) => clean(row.name));
  return { count, names };
}

/** One summary per Outlook Mail account, named by its sign-in address; one not-imported entry when there is none. */
export function outlookMailSummaries(db: Db): InspectionSummary[] {
  const accounts = outlookMailAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'outlook-mail',
        accountId: null,
        label: 'Outlook Mail',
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
    const count = // Current held messages only: Microsoft's proven deletion keeps its retained row (currentRecordSql).
      (
        stmt(
          db,
          `SELECT count(*) n FROM outlook_mail_messages m WHERE m.account_id=? AND ${OUTLOOK_HELD_SQL} AND ${currentRecordSql('m', '?', 'active')}`,
        ).get(account.id, account.id) as { n: number }
      ).n;
    // Answered by the partial index of incomplete bodies (migration 072), as Gmail's are.
    const pendingBodies = (
      stmt(
        db,
        `SELECT count(*) n FROM outlook_mail_messages m WHERE m.account_id=? AND m.normalized_status IN ('not-downloaded','partial','failed') AND ${OUTLOOK_HELD_SQL} AND ${currentRecordSql('m', '?', 'active')}`,
      ).get(account.id, account.id) as { n: number }
    ).n;
    // Files of held messages only, as `count`. A cloud link is never downloaded and settles as missing by design, so
    // it is no file transfer at all.
    const files = stmt(
      db,
      `SELECT coalesce(sum(d.state='downloading' OR (d.state='pending' AND (d.requested_at IS NOT NULL OR ${outlookInlineImageSql} OR (a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<${automaticDownloadLimitBytesFor('outlook-mail')})))),0) pendingAttachments,coalesce(sum(d.state IN ('failed','missing') AND coalesce(d.error_code,'')<>'attachment-auto-size-limit'),0) failedAttachments,
 coalesce(sum(d.state='downloaded'),0) storedAttachments FROM outlook_mail_attachment_downloads d
 JOIN outlook_mail_attachments a ON a.id=d.attachment_id JOIN outlook_mail_messages m ON m.record_id=a.record_id
 WHERE d.account_id=? AND a.kind<>'reference' AND ${OUTLOOK_HELD_SQL} AND ${currentRecordSql('m', '?', 'active')}`,
    ).get(account.id, account.id) as {
      pendingAttachments: number;
      failedAttachments: number;
      storedAttachments: number;
    };
    const state = stmt(
      db,
      'SELECT phase,last_success_at lastSuccess,lower_bound lowerBound FROM outlook_mail_account_state WHERE account_id=?',
    ).get(account.id) as { phase: string; lastSuccess: number | null; lowerBound: number | null } | undefined;
    return {
      source: 'outlook-mail' as const,
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      enabled: !!connection.enabled,
      ...(hidden
        ? {
            count: 0,
            pendingBodies: 0,
            pendingAttachments: 0,
            failedAttachments: 0,
            storedAttachments: 0,
            heldFolders: { count: 0, names: [] },
          }
        : { count, pendingBodies, ...files, heldFolders: heldFolders(db, account.id) }),
      phase: hidden ? 'cleanup-pending' : (state?.phase ?? 'not-imported'),
      lastSuccess: state?.lastSuccess ?? null,
      lowerBound: state?.lowerBound ?? null,
    };
  });
}

/** One account's held messages, newest first; under `inbox`, only the rows that list holds (inboxMembership.ts). */
export function listOutlookMailContent(
  db: Db,
  r: InspectionListRequest,
  // The listers' shared signature; unread takes no clock (chatUnreadStarts.ts).
  _now: number = Date.now(),
  inbox: InboxFilter | null = null,
): InspectionPage {
  const accountId = listableAccount(db, r, 'outlook-mail');
  if (accountId === null) return emptyPage();
  const cursor = r.cursor ? decodeCursor(r.cursor) : null;
  // Outlook's read flag, unless the user opened or re-marked it in Brief (recordReadState.ts).
  const rows = db
    .prepare(
      `SELECT m.record_id id,m.normalized_title title,m.normalized_preview preview,m.timestamp,m.context,${UNREAD_SQL['outlook-mail']} unread FROM outlook_mail_messages m
 WHERE ${listWhere('outlook-mail', inbox)} AND ${OUTLOOK_HELD_SQL} AND ${currentRecordSql('m', '@account', inbox ? 'active' : 'retrieval')} ${afterTimestampCursor(cursor, 'm.timestamp', 'm.record_id')}
 ORDER BY coalesce(m.timestamp,${MIN_TIMESTAMP}) DESC,m.record_id DESC LIMIT ?`,
    )
    .all(
      { ...readStateParams(accountId, _now), ...inbox?.params },
      ...afterTimestampCursorArgs(cursor),
      r.limit + 1,
    ) as Array<Omit<InspectionItem, 'source' | 'accountId' | 'unread'> & { unread: number }>;
  const { items, nextCursor } = pageOf(rows, r.limit, timestampCursorOf);
  // Each row names its sender (mailSenderLabel, recordContacts.ts).
  const ids = items.map((x) => x.id);
  const senders = mailSenders(db, 'outlook_mail_message_participants', ids),
    contacts = recordContacts(db, ids);
  const own = ownAddressSet(db);
  return {
    rows: items.map(({ unread, ...x }) => ({
      ...x,
      unread: unread === 1,
      source: 'outlook-mail',
      accountId,
      title: cleanTextOrNull(x.title),
      preview: clean(x.preview),
      from: mailSenderLabel(contacts.get(x.id), senders.get(x.id)),
      who: mailRowPerson(contacts.get(x.id), senders.get(x.id), own),
    })),
    nextCursor,
  };
}

/**
 * One held message's detail, or null when it is no longer in a held folder; a record without its message row is a
 * registry inconsistency and throws, as Gmail's does. Only sanitized text and metadata are selected; attachment bytes
 * stay with the file store. A cloud link (`reference`) carries its link and no download.
 */
export function inspectOutlookMail(db: Db, id: string, account: SourceAccount): OutlookMailDetail | null {
  const p = stmt(
    db,
    `SELECT timestamp,context,normalized_title title,normalized_body bodyMd,normalized_preview preview,body_format bodyFormat,normalized_status bodyStatus,
 deep_link deepLinkUri,message_id messageId,thread_id threadId,internet_message_id internetMessageId,folder_name folder,
 sent_at sentAt,received_at receivedAt,provider_unread unread,provider_starred flagged,categories_json categories,
 ${OUTLOOK_HELD_SQL} held FROM outlook_mail_messages m WHERE m.record_id=?`,
  ).get(id) as
    | (Pick<
        OutlookMailDetail,
        'timestamp' | 'context' | 'title' | 'bodyMd' | 'preview' | 'bodyFormat' | 'bodyStatus' | 'deepLinkUri'
      > & {
        messageId: string;
        threadId: string | null;
        internetMessageId: string | null;
        folder: string;
        sentAt: number | null;
        receivedAt: number | null;
        unread: number;
        flagged: number;
        categories: string;
        held: number;
      })
    | undefined;
  requireSource(p, 'source-registry-inconsistent');
  if (p.held !== 1) return null;
  const record = getSourceRecord(db, id)!;
  const contacts = contactsOfRecord(db, id);
  const participants = (
    stmt(
      db,
      "SELECT role,coalesce(name,'') name,value address FROM outlook_mail_message_participants WHERE record_id=? ORDER BY ordinal",
    ).all(id) as MailParticipant[]
  ).map((x) => ({
    role: x.role,
    name: clean(x.name),
    address: clean(x.address),
    contact: contacts.contactOf(x.address),
    shared: contacts.sharedOf(x.address) ?? undefined,
  }));
  const copy = outlookCopySql('d');
  const attachments = (
    stmt(
      db,
      `SELECT a.id,
       ${copy.name} filename, ${copy.mime} mimeType, ${copy.size} size,d.byte_count bytes,
       CASE WHEN (d.state='pending' AND d.requested_at IS NULL AND NOT ${outlookInlineImageSql} AND (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=${automaticDownloadLimitBytesFor('outlook-mail')})) OR (d.state='failed' AND d.error_code='attachment-auto-size-limit') THEN 'on-demand' ELSE d.state END state,d.error_code error,a.kind,a.link
 FROM outlook_mail_attachments a JOIN outlook_mail_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id=? ORDER BY a.attachment_key`,
    ).all(id) as OutlookMailDetail['attachments']
  ).map((x) => ({ ...normalizeInspectionFile(x), link: x.kind === 'reference' ? x.link : null }));
  const headers = stmt(
    db,
    'SELECT name,value FROM outlook_mail_message_headers WHERE record_id=? ORDER BY ordinal',
  ).all(id) as Array<{ name: string; value: string }>;
  const categories = (JSON.parse(p.categories) as string[]).map(clean);
  return {
    id,
    source: 'outlook-mail',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    timestamp: p.timestamp,
    context: p.context,
    title: p.title,
    preview: p.preview,
    bodyMd: p.bodyMd,
    bodyFormat: p.bodyFormat,
    bodyStatus: p.bodyStatus,
    deepLinkUri: p.deepLinkUri,
    participants,
    folder: clean(p.folder),
    read: p.unread === 0,
    flagged: p.flagged === 1,
    categories,
    attachments,
    enabled: !!getSourceConnection(db, account.id).enabled,
    // Main's Outlook module decides it from the account's sign-in (paused keeps one; a keep Disconnect forgets it).
    retained: false,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Message ID', value: p.messageId },
      { label: 'Conversation', value: p.threadId ?? 'Not recorded' },
      { label: 'Internet Message ID', value: clean(p.internetMessageId ?? 'Not recorded') },
      { label: 'Received', value: iso(p.receivedAt) },
      { label: 'Sent', value: iso(p.sentAt) },
      { label: 'Categories', value: categories.length ? categories.join(', ') : 'None' },
      ...headers.map((h) => ({ label: clean(h.name), value: clean(h.value) })),
    ],
  };
}
