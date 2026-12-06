/**
 * Inbox read state (inbox-read-state, migration 053). A record is unread when
 * its provider says so (Gmail's UNREAD label, Apple Mail's and Outlook's read
 * flags, Slack's read points) or, for iMessage and WhatsApp, which report no read state, when an
 * incoming message is dated at or after its account's fixed unread start (chatUnreadStarts.ts). What the user does in Brief
 * wins: opening a record in the Inbox reader marks it read, and Mark as unread
 * marks it unread. That choice is kept here, in Brief only; no provider is
 * ever written.
 *
 * The rule is SQL (UNREAD_SQL), so a row's `unread` flag and Inbox's Unread
 * filter (inbox-unread-filter) read the same expression, and the filter
 * applies before cursor limits.
 */
import type { Db } from '../index.js';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { SLACK_THREAD_INDEX } from '../slack/slackThreads';
import { CHAT_ADAPTERS } from '../chat/adapters/inboxFacts';
import { withLocalReadChoice } from '../chat/adapters/readSql';
import { chatUnreadStartSql } from './chatUnreadStarts';

/**
 * The named parameters UNREAD_SQL, unreadWhere and unreadWalks read: the account listed. A chat account's unread
 * start is read from chat_unread_starts by the SQL itself, so the rule takes no clock.
 */
export interface ReadStateParams {
  account: string;
}
export function readStateParams(account: string): ReadStateParams {
  return { account };
}
/** The listed account's unread start (`@account`), constant for the read, so a time index seeks from it. */
const CHAT_START = chatUnreadStartSql('@account');

/**
 * What the provider (or, for iMessage and WhatsApp, the account's unread start) says, as SQL over the source row `m`. Gmail's UNREAD label is
 * read from `gmail_messages.provider_unread`, the copy of it migration 059's triggers keep on every label write,
 * so the rule needs no label lookup and the account's unread rows have an index of their own.
 */
const PROVIDER_UNREAD_SQL: Record<InboxSource, string> = {
  gmail: '(m.provider_unread=1)',
  'apple-mail': '(m.read=0)',
  // Outlook's read flag (`provider_unread`, the repository's copy of !isRead), in a held folder only.
  'outlook-mail': '(m.provider_unread=1 AND m.held=1)',
  imessage: CHAT_ADAPTERS.imessage.providerUnreadSql,
  whatsapp: CHAT_ADAPTERS.whatsapp.providerUnreadSql,
  slack: CHAT_ADAPTERS.slack.providerUnreadSql,
};

/**
 * THE rule, as SQL over the source row `m` (0 or 1): the user's choice in
 * Brief when there is one, else what the provider says. Binds
 * ReadStateParams.
 */
export const UNREAD_SQL = Object.fromEntries(
  Object.entries(PROVIDER_UNREAD_SQL).map(([source, provider]) => [source, withLocalReadChoice(provider)]),
) as Record<InboxSource, string>;

/**
 * Slack's candidates: each conversation (and thread) from its read point on,
 * the read points first (CROSS JOIN keeps that order), then each one's
 * messages over the (account, conversation, ts) key or the thread's own
 * (account, conversation, thread, ts) index (migration 060). `bound` is an
 * extra term on the message `u` both arms carry: Ask's date bound (`@from`),
 * so a conversation read long ago contributes only the rows inside the range
 * instead of everything after its read point (the outer read applies the same
 * bound, so the rows are the same).
 */
const slackCandidates = (
  bound: string,
): string => `SELECT u.record_id FROM slack_conversations sc CROSS JOIN slack_messages u
    ON u.account_id=sc.account_id AND u.conversation_id=sc.conversation_id AND u.ts>sc.last_read${bound}
    WHERE sc.account_id=@account AND sc.last_read IS NOT NULL
  UNION SELECT u.record_id FROM slack_threads st CROSS JOIN slack_messages u INDEXED BY ${SLACK_THREAD_INDEX}
    ON u.account_id=st.account_id AND u.conversation_id=st.conversation_id AND u.thread_ts=st.thread_ts AND u.ts>st.last_read${bound}
    WHERE st.account_id=@account AND st.last_read IS NOT NULL`;

/**
 * The rows of an account that CAN be unread, read from an index instead of
 * every row of the account: never a rule of its own, only a superset of
 * PROVIDER_UNREAD_SQL (inboxUnread.test.ts checks it), to which the user's
 * own unread choices are added. Migration 059 holds the mail ones
 * (gmail_messages_unread, apple_mail_messages_unread) and 056 the choices
 * (record_read_state_unread), in partial indexes of unread rows only
 * (hotReadPlans.test.ts).
 */
const UNREAD_CANDIDATES_SQL: Record<InboxSource, string> = {
  // gmail_messages_unread (059): the account's messages Gmail labels UNREAD, never another account's.
  gmail: 'SELECT u.record_id FROM gmail_messages u WHERE u.account_id=@account AND u.provider_unread=1',
  // apple_mail_messages_unread (059): the account's messages whose read flag is clear.
  'apple-mail': 'SELECT u.record_id FROM apple_mail_messages u WHERE u.account_id=@account AND u.read=0',
  // outlook_mail_messages_unread (072): the account's held messages Outlook marks unread.
  'outlook-mail':
    'SELECT u.record_id FROM outlook_mail_messages u WHERE u.account_id=@account AND u.provider_unread=1 AND u.held=1',
  // The account's time index from its unread start.
  imessage: `SELECT u.record_id FROM imessage_messages u WHERE u.account_id=@account AND u.timestamp>=${CHAT_START}`,
  whatsapp: `SELECT u.record_id FROM whatsapp_messages u WHERE u.account_id=@account AND u.timestamp>=${CHAT_START}`,
  // Each conversation (and thread) from its read point on (slackCandidates).
  slack: slackCandidates(''),
};

/**
 * Inbox's Unread filter over the source row `m`: membership in the
 * candidates, or among the user's unread choices (record_read_state_unread),
 * and UNREAD_SQL. The caller reads the candidates first rather than the
 * account's time index (inboxMembership.ts listWhere).
 */
export function unreadWhere(source: InboxSource): string {
  return `m.record_id IN (${UNREAD_CANDIDATES_SQL[source]} UNION SELECT record_id FROM record_read_state WHERE read=0) AND ${UNREAD_SQL[source]}=1`;
}

/**
 * The same rows, as walks Ask's record reads take newest first (add-ask-attention-filters, design decision 2):
 * terms over the source row `m` (binding readStateParams) and the index each walk reads. A walk with an index reads
 * the account's candidates in time order (`timestamp DESC, record_id`), so a page stops after its LIMIT however many
 * unread rows the account holds; Slack's candidates come per conversation and are read and sorted, as Inbox does.
 * The last walk is the user's own unread choices. Each term carries UNREAD_SQL, the one rule; the walks only choose
 * the rows it is tested on, and together they are the candidates `unreadWhere` reads.
 */
const CHOICES = 'm.record_id IN (SELECT record_id FROM record_read_state WHERE read=0)';
const UNREAD_WALKS: Record<InboxSource, (o: UnreadWalkOptions) => Array<{ index: string | null; where: string }>> = {
  gmail: () => [{ index: 'gmail_messages_unread', where: 'm.account_id=@account AND m.provider_unread=1' }],
  'apple-mail': () => [{ index: 'apple_mail_messages_unread', where: 'm.account_id=@account AND m.read=0' }],
  'outlook-mail': () => [
    { index: 'outlook_mail_messages_unread', where: 'm.account_id=@account AND m.provider_unread=1 AND m.held=1' },
  ],
  imessage: () => [
    { index: 'imessage_messages_account_time', where: `m.account_id=@account AND m.timestamp>=${CHAT_START}` },
  ],
  whatsapp: () => [
    { index: 'whatsapp_messages_account_time', where: `m.account_id=@account AND m.timestamp>=${CHAT_START}` },
  ],
  // Under a lower date bound the candidates carry it too: they are read whole before the walk's own bound applies.
  slack: (o) => [
    {
      index: null,
      where: `+m.account_id=@account AND m.record_id IN (${o.from ? slackCandidates(' AND u.timestamp>=@from') : UNREAD_CANDIDATES_SQL.slack})`,
    },
  ],
};
/** `from`: the caller binds `@from` and bounds the walk's rows by it (`m.timestamp >= @from`), so a source may bound its candidates by it too. */
export interface UnreadWalkOptions {
  from?: boolean;
}
export function unreadWalks(
  source: InboxSource,
  options: UnreadWalkOptions = {},
): Array<{ index: string | null; where: string }> {
  return [...UNREAD_WALKS[source](options), { index: null, where: `+m.account_id=@account AND ${CHOICES}` }].map(
    (walk) => ({ index: walk.index, where: `${walk.where} AND ${UNREAD_SQL[source]}=1` }),
  );
}

/** Records the user's choice for a live record; false when there is none to mark. */
export function setRecordRead(db: Db, recordId: string, read: boolean, now: number): boolean {
  const live = db.prepare("SELECT 1 FROM source_records WHERE id=? AND state='live'").get(recordId);
  if (!live) return false;
  db.prepare(
    `INSERT INTO record_read_state(record_id,read,updated_at,choice_revision) VALUES (?,?,?,1)
  ON CONFLICT(record_id) DO UPDATE SET read=excluded.read,updated_at=excluded.updated_at,choice_revision=record_read_state.choice_revision+1`,
  ).run(recordId, read ? 1 : 0, now);
  return true;
}
