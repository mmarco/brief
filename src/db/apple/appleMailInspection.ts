import { sourceCheckpoint } from '../source/sourceSync';
import { isContentBrowsable } from '../source/sourceLifecycle';
import { listWhere, type InboxFilter } from '../inbox/inboxMembership';
import { mailBodyOrInlineSql } from '../source/mailAttachmentPolicy';
import type { Db } from '../index';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';
import { appleMailAccounts } from './appleMailAccounts';
import { getSourceConnection, getSourceAccount, phaseHidden } from '../source/sourceAccounts';
import { currentRecordSql, getSourceRecord } from '../source/sourceRecords';
import { decodeCursor } from '../_cursor';
import { requireSource } from '../../source/contract';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';
import { ownAddressSet } from '../searchPlace';
import {
  contactsOfRecord,
  mailRowPerson,
  mailSenderLabel,
  mailSenders,
  recordContacts,
} from '../contacts/recordContacts';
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
  InspectionItem,
  AppleMailDetail,
  MailAttachment,
  MailParticipant,
} from '../../shared/web/sourceInspection';
export function appleMailSummaries(db: Db): InspectionSummary[] {
  const accounts = appleMailAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'apple-mail',
        accountId: null,
        label: 'Apple Mail',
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
        // Current messages only: a verified deletion keeps its retained row (currentRecordSql).
        `SELECT coalesce(sum(attachment_coverage='unknown'),0) unknownAttachmentMessages,count(*) count,coalesce(sum(normalized_status IN ('not-downloaded','partial','failed')),0) pendingBodies FROM apple_mail_messages m WHERE m.account_id=? AND ${currentRecordSql('m', '?', 'active')}`,
      )
      .get(a.id, a.id) as {
      count: number;
      pendingBodies: number;
      unknownAttachmentMessages: number;
    };
    const files = db
      .prepare(
        `SELECT coalesce(sum(d.state='downloading' OR (d.state='pending' AND (d.requested_at IS NOT NULL OR EXISTS(SELECT 1 FROM apple_mail_attachments a WHERE a.id=d.attachment_id AND (${mailBodyOrInlineSql} OR (a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<${automaticDownloadLimitBytesFor('apple-mail')})))))),0) pendingAttachments,coalesce(sum(state IN ('failed','missing','not-downloaded') AND coalesce(error_code,'')<>'attachment-auto-size-limit'),0) failedAttachments FROM apple_mail_attachment_downloads d
        WHERE d.account_id=? AND d.attachment_id NOT IN (SELECT x.id FROM apple_mail_attachments x JOIN source_records r ON r.id=x.record_id WHERE r.account_id=? AND r.state='deleted')`,
      )
      .get(a.id, a.id) as {
      pendingAttachments: number;
      failedAttachments: number;
    };
    const state = db
      .prepare(
        'SELECT phase,last_success_at lastSuccess,lower_bound lowerBound FROM apple_mail_cutover_state WHERE account_id=?',
      )
      .get(a.id) as
      | {
          phase: string;
          lastSuccess: number | null;
          lowerBound: number | null;
        }
      | undefined;
    const checkpoint = sourceCheckpoint(db, a.id, 'apple-mail-source-v1');
    const excludedUnknownDateCount =
      checkpoint &&
      typeof checkpoint === 'object' &&
      !Array.isArray(checkpoint) &&
      typeof checkpoint.excludedUnknownDateCount === 'number'
        ? checkpoint.excludedUnknownDateCount
        : 0;
    return {
      excludedUnknownDateCount,
      source: 'apple-mail',
      accountId: a.id,
      label: clean(a.label ?? a.authority),
      enabled: !!c.enabled,
      ...counts,
      ...files,
      phase: phaseHidden(c.phase) ? 'cleanup-pending' : (state?.phase ?? 'not-imported'),
      lastSuccess: state?.lastSuccess ?? null,
      lowerBound: state?.lowerBound ?? null,
      ...(phaseHidden(c.phase) ? { count: 0 } : {}),
    };
  });
}
export function listAppleMailContent(
  db: Db,
  r: InspectionListRequest,
  // The listers' shared signature; unread takes no clock (chatUnreadStarts.ts).
  _now: number = Date.now(),
  inbox: InboxFilter | null = null,
): InspectionPage {
  const accountId = listableAccount(db, r, 'apple-mail');
  if (accountId === null) return emptyPage();
  const cursor = r.cursor ? decodeCursor(r.cursor) : null;
  // Mail's own read flag, unless the user opened or re-marked it in Brief (recordReadState.ts).
  const rows = db
    .prepare(
      `SELECT m.record_id id,m.normalized_title title,m.normalized_preview preview,m.timestamp,m.context,${UNREAD_SQL['apple-mail']} unread FROM apple_mail_messages m
 WHERE ${listWhere('apple-mail', inbox)} AND ${currentRecordSql('m', '@account', inbox ? 'active' : 'retrieval')} ${afterTimestampCursor(cursor, 'm.timestamp', 'm.record_id')}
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
  const senders = mailSenders(db, 'apple_mail_message_participants', ids),
    contacts = recordContacts(db, ids);
  const own = ownAddressSet(db);
  return {
    rows: items.map(({ unread, ...x }) => ({
      ...x,
      unread: unread === 1,
      source: 'apple-mail',
      accountId,
      title: cleanTextOrNull(x.title),
      preview: clean(x.preview),
      from: mailSenderLabel(contacts.get(x.id), senders.get(x.id)),
      who: mailRowPerson(contacts.get(x.id), senders.get(x.id), own),
    })),
    nextCursor,
  };
}
export function inspectAppleMail(db: Db, id: string): AppleMailDetail | null {
  const r = getSourceRecord(db, id);
  if (!r || r.kind !== 'apple-mail' || !isContentBrowsable(db, r)) return null;
  const c = getSourceConnection(db, r.account_id);
  if (phaseHidden(c.phase)) return null;
  const p = db
    .prepare(
      `SELECT timestamp,context,normalized_title title,normalized_preview preview,normalized_body bodyMd,body_format bodyFormat,normalized_status bodyStatus,deep_link deepLinkUri,
 mailbox_key,source_message_id,rfc_message_id,sent_at,received_at,read,flagged,attachment_coverage FROM apple_mail_messages WHERE record_id=?`,
    )
    .get(id) as
    | (Pick<
        AppleMailDetail,
        'timestamp' | 'context' | 'title' | 'preview' | 'bodyMd' | 'bodyFormat' | 'bodyStatus' | 'deepLinkUri'
      > & {
        mailbox_key: string;
        source_message_id: string | null;
        rfc_message_id: string | null;
        sent_at: number | null;
        received_at: number | null;
        read: number;
        flagged: number;
        attachment_coverage: string;
      })
    | undefined;
  requireSource(p, 'source-registry-inconsistent');
  const a = getSourceAccount(db, r.account_id);
  const participants = (
    db
      .prepare(
        "SELECT role,coalesce(name,'') name,value address FROM apple_mail_message_participants WHERE record_id=? ORDER BY ordinal",
      )
      .all(id) as MailParticipant[]
  ).map((x) => ({ ...x, name: clean(x.name), address: clean(x.address) }));
  const contacts = contactsOfRecord(db, id);
  const named = participants.map((x) => ({
    ...x,
    contact: contacts.contactOf(x.address),
    shared: contacts.sharedOf(x.address) ?? undefined,
  }));
  const attachments = (
    db
      .prepare(
        `SELECT a.id,CASE WHEN a.body_format IS NOT NULL THEN 'Message body ('||a.body_format||')' ELSE a.filename END filename,a.mime_type mimeType,a.declared_size size,d.byte_count bytes,
         CASE WHEN (d.state='pending' AND d.requested_at IS NULL AND NOT ${mailBodyOrInlineSql} AND (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=${automaticDownloadLimitBytesFor('apple-mail')})) OR (d.state='failed' AND d.error_code='attachment-auto-size-limit') THEN 'on-demand' ELSE d.state END state,d.error_code error FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id=? ORDER BY a.part_key`,
      )
      .all(id) as MailAttachment[]
  ).map((x) => ({ ...x, filename: clean(x.filename), mimeType: clean(x.mimeType) }));
  const headers = db
    .prepare('SELECT name,value FROM apple_mail_message_headers WHERE record_id=? ORDER BY ordinal')
    .all(id) as Array<{
    name: string;
    value: string;
  }>;
  return {
    id,
    source: 'apple-mail',
    accountId: a.id,
    accountLabel: clean(a.label ?? a.account_key),
    title: p.title,
    preview: p.preview,
    timestamp: p.timestamp,
    context: p.context,
    bodyMd: p.bodyMd,
    bodyFormat: p.bodyFormat,
    bodyStatus: p.bodyStatus,
    deepLinkUri: p.deepLinkUri,
    participants: named,
    attachments,
    mailbox: clean(p.mailbox_key),
    read: !!p.read,
    flagged: !!p.flagged,
    enabled: !!c.enabled,
    fields: [
      { label: 'Sent', value: p.sent_at === null ? 'Not recorded' : new Date(p.sent_at).toISOString() },
      { label: 'Received', value: p.received_at === null ? 'Not recorded' : new Date(p.received_at).toISOString() },
      { label: 'Attachment coverage', value: p.attachment_coverage },
      { label: 'Stored ID', value: r.id },
      { label: 'Source revision', value: String(r.revision) },
      { label: 'RFC Message-ID', value: clean(p.rfc_message_id ?? 'Not recorded') },
      ...headers.map((h) => ({ label: clean(h.name), value: clean(h.value) })),
    ],
  };
}
