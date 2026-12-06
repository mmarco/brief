/** Inbox is a view of committed source facts, not a new source or a deletion rule. */
import { accountsInMode } from '../accountMode';
import type { Db } from '../index';
import { stmt } from '../statements';
import { readMemo } from '../readMemo';
import { currentRecordSql, getSourceRecord } from '../source/sourceRecords';
import { getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { INBOX_FEED_SOURCES, type InboxSource, type InboxAccountCount } from '../../shared/web/sourceInspection';
import { readStateParams, UNREAD_SQL, unreadWalks, unreadWhere, type UnreadWalkOptions } from './recordReadState';
import { chatUnreadStartsOf } from './chatUnreadStarts';
import { CHAT_ADAPTERS } from '../chat/adapters/inboxFacts';
import { OUTLOOK_HELD_SQL } from '../outlook-mail/outlookMail';
import {
  APPLE_MAIL_HAS_PATH_SQL as appleMailHasPath,
  APPLE_MAIL_PATH_SQL as appleMailPath,
  APPLE_MAIL_SCHEME_GATE_SQL as appleMailSchemeGate,
} from '../apple/appleMailMailboxUrl';
import { INBOX_TABLE, inboxHeldWhere, sourceHeldWhere, type InboxAccount } from './inboxIdentity';

export { INBOX_NATIVE_COLUMN, INBOX_TABLE, inboxHeldWhere, inboxIdentitySql, type InboxAccount } from './inboxIdentity';

// An exact decoded Inbox path can contain only these five ASCII letters. Decode
// their percent escapes in SQL; every other escape (including an encoded slash)
// remains unmatched. This keeps the one predicate usable before every LIMIT.
const decodedAppleMailPath = Object.entries({
  '%69': 'i',
  '%49': 'i',
  '%6e': 'n',
  '%4e': 'n',
  '%62': 'b',
  '%42': 'b',
  '%6f': 'o',
  '%4f': 'o',
  '%78': 'x',
  '%58': 'x',
}).reduce((path, [escape, letter]) => `replace(${path},'${escape}','${letter}')`, appleMailPath);
export const INBOX_WHERE: Record<InboxSource, string> = {
  // INBOX without DRAFT: the message row's copy of those labels, which migration 059's triggers keep on every label write.
  gmail: '(m.provider_inbox=1)',
  'apple-mail': `${appleMailSchemeGate} AND ${appleMailHasPath}
    AND ${decodedAppleMailPath}='inbox'`,
  // Outlook's Inbox folder (Focused and Other alike) without drafts: the row's copy the repository derives on every
  // write; a held folder only (OUTLOOK_HELD_SQL), so the account's partial outlook_mail_messages_inbox holds them.
  'outlook-mail': `(m.provider_inbox=1 AND ${OUTLOOK_HELD_SQL})`,
  imessage: CHAT_ADAPTERS.imessage.inboxWhere,
  whatsapp: CHAT_ADAPTERS.whatsapp.inboxWhere,
  slack: CHAT_ADAPTERS.slack.inboxWhere,
};

/**
 * Each source's (account, native conversation, newest first) index: the order a conversation's representative and
 * history are read in. Outlook's holds `held` after the conversation (072), so its held reads seek it.
 */
export const INBOX_HISTORY_INDEX: Record<InboxSource, string> = {
  gmail: 'gmail_thread_history',
  'apple-mail': 'apple_mail_thread_history',
  'outlook-mail': 'outlook_mail_thread_history',
  imessage: 'imessage_chat_history',
  whatsapp: 'whatsapp_chat_history',
  slack: 'slack_chat_history',
};

export function isInboxSource(value: string): value is InboxSource {
  return (INBOX_FEED_SOURCES as readonly string[]).includes(value);
}

/** Missing and pending-deletion records are not Inbox members. */
export function isInboxRecord(db: Db, id: string): boolean {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.state !== 'live' ||
    !isInboxSource(record.kind) ||
    phaseHidden(getSourceConnection(db, record.account_id).phase)
  )
    return false;
  const row = db
    .prepare(`SELECT 1 FROM ${INBOX_TABLE[record.kind]} m WHERE m.record_id=? AND ${INBOX_WHERE[record.kind]}`)
    .get(id);
  return row !== undefined;
}

/**
 * inboxHeldWhere for every row of the bound `@account`, as one list instead of a lookup per row: each message row
 * references its own account's source record (a foreign key, ON DELETE CASCADE, enforced by `open`) and a record is
 * `live` or `deleted` (its CHECK), so a row's record is live exactly when it is not among the account's deleted
 * records. Those few are read from migration 070's partial source_records_deleted (consolidate-inbox-filters 8.4), so
 * a read that visits every row of an account (a count, a grouping) never walks the account's records either. The
 * predicate and its invariants are sourceRecords.ts' `currentRecordSql` for the `active` purpose: Inbox never shows
 * a record retained Deleted at source.
 */
export function accountHeldWhere(source: InboxSource): string {
  return `${currentRecordSql('m', '@account', 'active')}${sourceHeldWhere(source, 'm')}`;
}

/** An Inbox list's filter (inbox-unread-filter): only unread items, by recordReadState.ts's rule. */
export interface InboxFilter {
  unread: boolean;
  where?: string;
  params?: Record<string, string>;
  /** The filter's `where` drives the read by record id; keep SQLite off the account's time index. */
  accountUnindexed?: boolean;
}

/**
 * The rows of one account a list holds, as SQL over the source row `m`:
 * every row for Content (`inbox` null), Inbox members for Inbox, and only
 * unread ones under the Unread filter. It precedes every cursor and LIMIT.
 * Binds readStateParams (`@account`).
 */
export function listWhere(source: InboxSource, inbox: InboxFilter | null): string {
  const unread = inbox?.unread ? unreadWhere(source) : null;
  // `+` keeps SQLite off the account's time index under the filter: it reads
  // the unread rows from their own index (migrations 059 and 056) and sorts them,
  // instead of walking every row of the account to find sparse unread ones.
  const account = unread || inbox?.accountUnindexed ? '+m.account_id=@account' : 'm.account_id=@account';
  return [account, ...(inbox ? [inbox.where ?? INBOX_WHERE[source]] : []), ...(unread ? [unread] : [])].join(' AND ');
}

/**
 * The Inbox sources' accounts that are not being deleted or disconnected (retained accounts stay visible), in every
 * account mode. Background work (the priority matcher) uses this; what the user sees uses visibleInboxAccounts.
 */
export function connectedInboxAccounts(db: Db): InboxAccount[] {
  return db
    .prepare(
      `SELECT a.id,a.source FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source IN (${INBOX_FEED_SOURCES.map(() => '?').join(',')}) AND c.phase NOT IN ('deleting','disconnecting') ORDER BY a.source,a.id`,
    )
    .all(...INBOX_FEED_SOURCES) as InboxAccount[];
}

/** The connected Inbox accounts the account mode shows (add-account-modes D4): every Inbox read's account list. */
export function visibleInboxAccounts(db: Db): InboxAccount[] {
  const accounts = connectedInboxAccounts(db);
  const shown = accountsInMode(db);
  return shown ? accounts.filter((a) => shown.has(a.id)) : accounts;
}

/**
 * The chat input of Inbox reads' keys (memoize-unchanged-inbox-reads D3): each iMessage and WhatsApp account's fixed
 * unread start (chatUnreadStarts.ts), read from the table. It no longer depends on the time: chat unread state changes
 * only with a commit (a message, a read choice, a new start), and any commit by another connection clears the memo.
 * Other sources' unread state comes from the source (mail flags, Slack read markers).
 */
export function chatUnreadBoundaries(db: Db, accounts: readonly InboxAccount[]): number[] {
  const chats = accounts.filter((a) => a.source === 'imessage' || a.source === 'whatsapp').map((a) => a.id);
  const starts = chatUnreadStartsOf(db, chats);
  return chats.map((id) => starts.get(id) as number);
}

/**
 * Inbox membership of the rag document `d` (an alias of `rag_documents`), for
 * Ask's record reads (add-ask-attention-filters): an EXISTS over each Inbox
 * source's own row under INBOX_WHERE, the rule Inbox lists by. INBOX_WHERE
 * binds no account, so one text serves every account; it binds nothing at all.
 * A source without an Inbox matches nothing. Inbox membership is dense, so the
 * caller tests it per row on its newest-first walk (a primary-key lookup).
 */
export function inboxMemberSql(d: string): string {
  const arms = INBOX_FEED_SOURCES.map(
    (source) =>
      `(${d}.kind='${source}' AND EXISTS (SELECT 1 FROM ${INBOX_TABLE[source]} m WHERE m.record_id=${d}.record_id AND ${INBOX_WHERE[source]}))`,
  );
  return `(${d}.kind IN (${INBOX_FEED_SOURCES.map((source) => `'${source}'`).join(',')}) AND (${arms.join(' OR ')}))`;
}

/**
 * Unread Inbox membership of the rag document `d`, tested per row (add-ask-attention-filters): an EXISTS over each
 * Inbox source's row under INBOX_WHERE and UNREAD_SQL, the rules Inbox lists and marks by. Neither binds anything
 * (UNREAD_SQL reads each row's own account's unread start). Ask uses it when another, sparser filter drives the read (a reply
 * chain, mentions, a thread); unread alone reads each account's unread rows instead (`unreadInboxWalks`).
 */
export function unreadMemberSql(d: string): string {
  const arms = INBOX_FEED_SOURCES.map(
    (source) =>
      `(${d}.kind='${source}' AND EXISTS (SELECT 1 FROM ${INBOX_TABLE[source]} m WHERE m.record_id=${d}.record_id AND ${INBOX_WHERE[source]} AND ${UNREAD_SQL[source]}=1))`,
  );
  return `(${d}.kind IN (${INBOX_FEED_SOURCES.map((source) => `'${source}'`).join(',')}) AND (${arms.join(' OR ')}))`;
}

/**
 * One account's unread Inbox rows as walks over the source row `m` (recordReadState.ts `unreadWalks` and
 * INBOX_WHERE; binds readStateParams): Ask's unread listing reads each account's walks newest first and merges the
 * accounts, as Inbox's All sources feed merges its accounts' pages, and its unread counts union them. Together the
 * walks hold exactly the rows `listWhere(source, {unread: true})` holds.
 */
export function unreadInboxWalks(
  source: InboxSource,
  options: UnreadWalkOptions = {},
): Array<{ table: string; index: string | null; where: string }> {
  return unreadWalks(source, options).map((walk) => ({
    table: INBOX_TABLE[source],
    index: walk.index,
    where: `${walk.where} AND ${INBOX_WHERE[source]}`,
  }));
}

/**
 * Includes visible accounts with zero eligible messages; retained accounts remain visible. Under `unread`, counts unread
 * members only. Counts held rows only (inboxHeldWhere), as the grouped Inbox list's messageCount does.
 */
export function inboxAccountCounts(db: Db, filter: Partial<InboxFilter> = {}): InboxAccountCount[] {
  const inbox: InboxFilter = { unread: filter.unread === true };
  const accounts = visibleInboxAccounts(db);
  // Unchanged committed state, filter and chat unread starts: the previous counts (memoize-unchanged-inbox-reads D3, D4).
  return readMemo(db, 'inboxAccountCounts', JSON.stringify([inbox, chatUnreadBoundaries(db, accounts)]), () =>
    accounts.map(({ id, source }) => ({
      source,
      accountId: id,
      count: (
        db
          .prepare(
            `SELECT count(*) n FROM ${INBOX_TABLE[source]} m WHERE ${listWhere(source, inbox)} AND ${inboxHeldWhere(source)}`,
          )
          .get(readStateParams(id)) as { n: number }
      ).n,
    })),
  );
}

/** An account's Inbox members and its unread members: the rows inboxAccountCounts counts with `{}` and `{unread: true}`. */
export interface InboxMemberCount {
  source: InboxSource;
  accountId: string;
  all: number;
  unread: number;
}

/**
 * The sidebar's Inbox and Unread counts (inboxFilterCounts, consolidate-inbox-filters 8.4): every visible account's
 * members and unread members, the same rows inboxAccountCounts counts, held by accountHeldWhere. Gmail's members
 * are mostly unread, so one walk of migration 070's covering gmail_messages_inbox counts both (UNREAD_SQL reads only
 * the indexed `provider_unread` and the user's choice), where a lookup per unread message would read its row. The
 * other sources read their unread rows first (listWhere) and count members on their own.
 */
export function inboxMemberCounts(db: Db): InboxMemberCount[] {
  const count = (source: InboxSource, unread: boolean): string =>
    `SELECT count(*) n FROM ${INBOX_TABLE[source]} m WHERE ${listWhere(source, { unread })} AND ${accountHeldWhere(source)}`;
  const gmail = `SELECT count(*) n,coalesce(sum(${UNREAD_SQL.gmail}=1),0) unread FROM gmail_messages m
    WHERE m.account_id=@account AND ${INBOX_WHERE.gmail} AND ${accountHeldWhere('gmail')}`;
  return visibleInboxAccounts(db).map(({ id, source }) => {
    const params = readStateParams(id);
    if (source === 'gmail') {
      const row = stmt(db, gmail).get(params) as { n: number; unread: number };
      return { source, accountId: id, all: row.n, unread: row.unread };
    }
    const n = (unread: boolean) => (stmt(db, count(source, unread)).get(params) as { n: number }).n;
    return { source, accountId: id, all: n(false), unread: n(true) };
  });
}
