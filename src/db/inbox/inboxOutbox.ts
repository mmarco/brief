/**
 * Inbox Drafts and Sent (inbox-filters, Decision 7): per-source streams, each an ordered walk of its own index
 * (070; chat_drafts_updated, 062), merged newest first under one cursor. Local chat drafts come from chat_drafts
 * (owner chatDrafts.ts). Nothing here marks a record read.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import {
  INBOX_PAGE_SIZE,
  inboxChoiceKey,
  inboxGroupOf,
  inboxChoiceScope,
  type InboxChoicePageRequest,
  type InboxConversationRef,
  type InboxOutboxKind,
  type InboxOutboxPage,
  type InboxOutboxRow,
} from '../../shared/web/inboxConversations';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { isChatSource } from '../../shared/web/chat';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { requireSource } from '../../source/contract';
import { decodeOutboxCursor, encodeOutboxCursor } from '../_cursor';
import { MIN_TIMESTAMP, cleanText } from '../source/inspectionHelpers';
import { sentWhereSql } from './inboxSentRule';
import { chatDescriptor } from '../chat/chatLabels';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';
import { inboxHeldWhere, inboxScopeAccounts } from './inboxConversations';
import { newTeamsChatPending, teamsSendPendingSql } from '../teams/teamsDrafts';
import { untouchedNewEmailDraftSql } from '../email-compose/drafts';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE, accountHeldWhere, type InboxAccount } from './inboxMembership';

type Tab = 'drafts' | 'sent';
interface Position {
  timestamp: number;
  key: string;
}
interface Item extends Position {
  kind: InboxOutboxKind;
  source: InboxSource;
  accountId: string;
  recordId: string | null;
  draftId: string | null;
  native: string | null;
  subject: string | null;
  excerpt: string;
  toJson: string | null;
  /** A Teams draft whose send is pending (in flight or uncertain): its row shows "Send status unknown". */
  pending: boolean;
}
/** One stream: a record table walked down `index`, narrowed by `where` (alias `m`, `@account` bound). */
interface Stream {
  index: string;
  where: string;
  params: Record<string, string>;
  kind: InboxOutboxKind;
}
const TIME = `coalesce(m.timestamp,${MIN_TIMESTAMP})`;
/** Each mail source's participants table, read for a row's "To …". */
const MAIL_PARTICIPANTS: Partial<Record<InboxSource, string>> = {
  gmail: 'gmail_message_participants',
  'apple-mail': 'apple_mail_message_participants',
  'outlook-mail': 'outlook_mail_message_participants',
};
const EXCERPT_CHARS = 512;
/** SQLite's BINARY order (UTF-8 bytes), the order `record_id DESC` and `id DESC` walk in. */
const compareKeys = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const isAfter = (row: Position, position: Position | null): boolean =>
  !position ||
  row.timestamp < position.timestamp ||
  (row.timestamp === position.timestamp && compareKeys(row.key, position.key) < 0);
const newestFirst = (a: Position, b: Position): number => b.timestamp - a.timestamp || compareKeys(b.key, a.key);

/** One index walk: rows at or before the cursor's time, the cursor's ties skipped by key, until `want` rows. */
function walk(
  db: Db,
  sql: string,
  params: Record<string, string | number>,
  position: Position | null,
  want: number,
  map: (row: Record<string, unknown>) => Item,
): Item[] {
  const out: Item[] = [];
  const rows = stmt(db, sql).iterate({ ...params, before: position?.timestamp ?? Number.MAX_SAFE_INTEGER });
  for (const raw of rows as IterableIterator<Record<string, unknown>>) {
    const item = map(raw);
    if (isAfter(item, position)) out.push(item);
    if (out.length >= want) break;
  }
  return out;
}

// Brief's one Sent rule lives in a leaf module, so the attention reads can use it without loading the Chat readers.
export { sentWhereSql };

/** The record streams one account contributes to a tab. Apple Mail's role mailboxes are read once here, per account. */
function recordStreams(db: Db, account: InboxAccount, tab: Tab): Stream[] {
  const kind: InboxOutboxKind = tab === 'sent' ? 'sent' : 'mail-draft';
  if (account.source === 'gmail')
    return tab === 'sent'
      ? [{ index: 'gmail_messages_sent', where: sentWhereSql('gmail', 'm'), params: {}, kind }]
      : [{ index: 'gmail_messages_draft', where: 'm.provider_draft=1', params: {}, kind }];
  if (account.source === 'apple-mail')
    // One stream per mailbox, so each is an ordered range of (account_id, mailbox_key, time DESC).
    return appleMailRoleMailboxKeys(db, tab, [account.id]).map((mailbox) => ({
      index: 'apple_mail_messages_mailbox_time',
      where: 'm.mailbox_key=@mailbox',
      params: { mailbox },
      kind,
    }));
  if (account.source === 'outlook-mail')
    // Sent Items and drafts in a held folder (072's partial indexes), never a folder Brief does not hold.
    return tab === 'sent'
      ? [{ index: 'outlook_mail_messages_sent', where: sentWhereSql('outlook-mail', 'm'), params: {}, kind }]
      : [{ index: 'outlook_mail_messages_draft', where: 'm.provider_draft=1 AND m.held=1', params: {}, kind }];
  // Provider chat drafts are not acquired; local drafts are their own stream. A source that is neither has none.
  if (tab === 'drafts' || !isChatSource(account.source)) return [];
  return [
    {
      index: `${account.source}_messages_outgoing`,
      where: sentWhereSql(account.source, 'm'),
      params: {},
      kind,
    },
  ];
}
/**
 * A stream's statement; inboxHeldWhere keeps live records only and, for Slack, leaves system messages out. A count
 * visits every row, so it tests the same rule as accountHeldWhere (8.4).
 */
function streamSql(source: InboxSource, stream: Stream, count: boolean): string {
  const held = count ? accountHeldWhere(source) : inboxHeldWhere(source);
  const from = `FROM ${INBOX_TABLE[source]} m INDEXED BY ${stream.index} WHERE m.account_id=@account AND ${stream.where} AND ${held}${stream.kind === 'mail-draft' ? boundPrivateDraft(source) : ''}`;
  if (count) return `SELECT count(*) n ${from}`;
  const participants = MAIL_PARTICIPANTS[source] ?? null;
  // "To …" for mail: the first recipients' addresses, never a header display name.
  const to = participants
    ? `(SELECT json_group_array(value) FROM (SELECT p.value FROM ${participants} p WHERE p.record_id=m.record_id AND p.role='to' ORDER BY p.ordinal LIMIT 3))`
    : 'NULL';
  return `SELECT m.record_id recordId,${TIME} timestamp,nullif(m.${INBOX_NATIVE_COLUMN[source]},'') native,${inboxGroupOf(source) === 'email' ? 'm.title' : 'NULL'} subject,
    substr(coalesce(nullif(m.normalized_preview,''),m.normalized_body),1,${EXCERPT_CHARS}) excerpt,${to} toJson
    ${from} AND ${TIME}<=@before ORDER BY ${TIME} DESC,m.record_id DESC`;
}
const countOf = (db: Db, sql: string, params: Record<string, string | number>): number =>
  (stmt(db, sql).get(params) as { n: number }).n;
/**
 * A cleared Teams draft keeps its row and version, so a delayed save cannot bring back a discarded draft
 * (teamsDrafts.ts); it is not a draft to list.
 */
const LISTED_DRAFT = "NOT (d.source='teams' AND d.body='')";
/**
 * A Teams conversation draft is pending by teamsSendPendingSql. A new Teams chat's draft (no conversation) reads its
 * account key and its people in order, so the mapper can ask newTeamsChatPending: the same rules as the Teams drafts.
 */
const DRAFTS_SQL = `SELECT d.id draftId,d.updated_at timestamp,d.source source,d.account_id accountId,d.conversation_id native,
  substr(d.body,1,${EXCERPT_CHARS}) excerpt,
  CASE WHEN d.source='teams' AND d.conversation_id IS NOT NULL
    THEN ${teamsSendPendingSql('d.account_id', 'd.conversation_id', "nullif(d.parent_id,'')")} END pending,
  CASE WHEN d.source='teams' AND d.conversation_id IS NULL
    THEN (SELECT a.account_key FROM source_accounts a WHERE a.id=d.account_id) END teamsKey,
  CASE WHEN d.source='teams' AND d.conversation_id IS NULL
    THEN (SELECT json_group_array(native_id) FROM (SELECT p.native_id FROM chat_draft_recipients p
      WHERE p.draft_id=d.id ORDER BY p.ordinal)) END teamsPeople
  FROM chat_drafts d INDEXED BY chat_drafts_updated WHERE d.account_id IN (SELECT value FROM json_each(@accounts)) AND d.updated_at<=@before
    AND ${LISTED_DRAFT}
  ORDER BY d.updated_at DESC,d.id DESC`;
const DRAFTS_COUNT_SQL = `SELECT count(*) n FROM chat_drafts d WHERE d.account_id IN (SELECT value FROM json_each(@accounts))
  AND ${LISTED_DRAFT}`;
/** A verified origin or a committed provider binding suppresses its imported twin. */
const EMAIL_DRAFTS_SQL = `SELECT d.id draftId,d.updated_at timestamp,d.provider source,d.account_id accountId,
  json_extract(d.fields_json,'$.subject') subject,substr(json_extract(d.fields_json,'$.markdown'),1,${EXCERPT_CHARS}) excerpt,
  json_array(json_extract(d.fields_json,'$.to')) toJson
  FROM email_compose_drafts d INDEXED BY email_compose_drafts_account_page
  WHERE d.account_id IN (SELECT value FROM json_each(@accounts)) AND d.state='active' AND d.updated_at<=@before
    AND NOT ${untouchedNewEmailDraftSql('d')}
  ORDER BY d.updated_at DESC,d.id DESC`;
const EMAIL_DRAFTS_COUNT_SQL = `SELECT count(*) n FROM email_compose_drafts d
  WHERE d.account_id IN (SELECT value FROM json_each(@accounts)) AND d.state='active'
    AND NOT ${untouchedNewEmailDraftSql('d')}`;
const boundPrivateDraft = (source: InboxSource): string => {
  if (source !== 'gmail' && source !== 'apple-mail' && source !== 'outlook-mail') return '';
  const mailbox =
    source === 'apple-mail' ? "AND json_extract(r.snapshot_json,'$.binding.mailboxId')=m.mailbox_key" : '';
  return ` AND NOT EXISTS (SELECT 1 FROM email_compose_drafts d
    JOIN source_connections c ON c.account_id=d.account_id AND c.generation=d.generation
    WHERE d.account_id=m.account_id AND d.provider='${source}' AND d.state='active'
      AND d.origin_record_id=m.record_id AND d.save_policy='local')
  AND NOT EXISTS (SELECT 1 FROM email_compose_drafts d INDEXED BY email_compose_drafts_account_page
    JOIN email_compose_provider_revisions r ON r.id=d.provider_revision_id
    WHERE d.account_id=m.account_id AND d.state='active' AND d.provider='${source}'
      AND r.stage='committed' AND r.local_revision=d.provider_saved_revision
      AND json_extract(r.snapshot_json,'$.binding.generation')=d.generation
      AND json_extract(r.snapshot_json,'$.binding.messageId')=m.message_id ${mailbox})`;
};

function read(db: Db, tab: Tab, req: InboxChoicePageRequest): InboxOutboxPage {
  requireSource(INBOX_SCHEMA.listPage.safeParse(req).success, 'invalid-inbox-request');
  const limit = req.limit ?? INBOX_PAGE_SIZE,
    scopeKey = `${tab}:${inboxChoiceKey(req.choice)}`;
  const position = req.cursor ? decodeOutboxCursor(req.cursor, scopeKey) : null;
  return db.transaction((): InboxOutboxPage => {
    const accounts = inboxScopeAccounts(db, inboxChoiceScope(req.choice));
    let total = 0;
    const items: Item[] = [];
    for (const account of accounts)
      for (const stream of recordStreams(db, account, tab)) {
        const params = { ...stream.params, account: account.id };
        total += countOf(db, streamSql(account.source, stream, true), params);
        items.push(
          ...walk(db, streamSql(account.source, stream, false), params, position, limit + 1, (r) => ({
            key: `record:${String(r.recordId)}`,
            timestamp: Number(r.timestamp),
            kind: stream.kind,
            source: account.source,
            accountId: account.id,
            recordId: String(r.recordId),
            draftId: null,
            native: (r.native as string | null) ?? null,
            subject: (r.subject as string | null) ?? null,
            excerpt: cleanText(String(r.excerpt ?? '')),
            toJson: (r.toJson as string | null) ?? null,
            pending: false,
          })),
        );
      }
    const chats = accounts.filter((a) => isChatSource(a.source)).map((a) => a.id);
    if (tab === 'drafts' && chats.length) {
      const params = { accounts: JSON.stringify(chats) };
      total += countOf(db, DRAFTS_COUNT_SQL, params);
      items.push(
        ...walk(db, DRAFTS_SQL, params, position, limit + 1, (r) => ({
          key: `draft:${String(r.draftId)}`,
          timestamp: Number(r.timestamp),
          kind: 'local-draft',
          source: r.source as InboxSource,
          accountId: String(r.accountId),
          recordId: null,
          draftId: String(r.draftId),
          native: (r.native as string | null) ?? null,
          subject: null,
          excerpt: cleanText(String(r.excerpt ?? '')),
          toJson: null,
          pending:
            r.pending === 1 ||
            (typeof r.teamsKey === 'string' &&
              newTeamsChatPending(db, r.teamsKey, JSON.parse(String(r.teamsPeople ?? '[]')) as string[])),
        })),
      );
    }
    const email = accounts.filter((a) => MAIL_PARTICIPANTS[a.source]).map((a) => a.id);
    if (tab === 'drafts' && email.length) {
      const params = { accounts: JSON.stringify(email) };
      total += countOf(db, EMAIL_DRAFTS_COUNT_SQL, params);
      items.push(
        ...walk(db, EMAIL_DRAFTS_SQL, params, position, limit + 1, (r) => ({
          key: `email-draft:${String(r.draftId)}`,
          timestamp: Number(r.timestamp),
          kind: 'email-draft',
          source: r.source as InboxSource,
          accountId: String(r.accountId),
          recordId: null,
          draftId: String(r.draftId),
          native: null,
          subject: (r.subject as string | null) ?? null,
          excerpt: cleanText(String(r.excerpt ?? '')),
          toJson: (r.toJson as string | null) ?? null,
          pending: false,
        })),
      );
    }
    items.sort(newestFirst);
    const page = items.slice(0, limit),
      last = page.at(-1),
      labels = new Map<string, string>();
    return {
      rows: page.map((item) => toRow(db, item, labels)),
      total,
      next: items.length > limit && last ? encodeOutboxCursor(scopeKey, last) : null,
    };
  })();
}

/** "To …": mail recipients' addresses; a chat's conversation label (once per conversation per page); a draft's recipients. */
function toRow(db: Db, item: Item, labels: Map<string, string>): InboxOutboxRow {
  let to = '';
  if (item.toJson) to = (JSON.parse(item.toJson) as string[]).map(cleanText).join(', ');
  else if (item.native && isChatSource(item.source)) {
    const ref = { source: item.source, accountId: item.accountId, nativeConversationId: item.native },
      key = JSON.stringify(ref);
    let label = labels.get(key);
    if (label === undefined) {
      try {
        label = chatDescriptor(db, ref).label;
      } catch (error) {
        // Only a conversation missing from the source's catalog; any other fault is the read's.
        if (!(error instanceof Error && error.message === 'chat-conversation-missing')) throw error;
        label = 'Conversation unavailable';
      }
      labels.set(key, label);
    }
    to = label;
  } else if (item.draftId)
    to = (
      stmt(db, 'SELECT label FROM chat_draft_recipients WHERE draft_id=? ORDER BY ordinal LIMIT 3').all(
        item.draftId,
      ) as Array<{ label: string }>
    )
      .map((r) => cleanText(r.label))
      .join(', ');
  const conversation: InboxConversationRef | null = item.recordId
    ? {
        source: item.source,
        accountId: item.accountId,
        identity: item.native ? { kind: 'native', id: item.native } : { kind: 'record', id: item.recordId },
      }
    : null;
  return {
    id: item.key,
    kind: item.kind,
    source: item.source,
    accountId: item.accountId,
    recordId: item.recordId,
    draftId: item.draftId,
    to: to || 'No recipient',
    subject: item.subject,
    excerpt: item.excerpt,
    timestamp: item.timestamp,
    conversation,
    ...(item.pending ? { pending: true as const } : {}),
  };
}

export const listInboxDrafts = (db: Db, req: InboxChoicePageRequest): InboxOutboxPage => read(db, 'drafts', req);
export const listInboxSent = (db: Db, req: InboxChoicePageRequest): InboxOutboxPage => read(db, 'sent', req);
/** One account's Drafts (provider plus local) and Sent totals, counted down the streams' own indexes. */
export function inboxOutboxCounts(db: Db, account: InboxAccount): { drafts: number; sent: number } {
  const sum = (tab: Tab) =>
    recordStreams(db, account, tab).reduce(
      (n, stream) =>
        n + countOf(db, streamSql(account.source, stream, true), { ...stream.params, account: account.id }),
      0,
    );
  const local = isChatSource(account.source)
    ? countOf(db, DRAFTS_COUNT_SQL, { accounts: JSON.stringify([account.id]) })
    : MAIL_PARTICIPANTS[account.source]
      ? countOf(db, EMAIL_DRAFTS_COUNT_SQL, { accounts: JSON.stringify([account.id]) })
      : 0;
  return { drafts: sum('drafts') + local, sent: sum('sent') };
}
