/**
 * Each filtered Inbox view's eligibility (consolidate-inbox-filters Decision 3) as an InboxFilter over alias `m`.
 * All and Unread keep Inbox membership and never come here; FILTERED_VIEWS names the views that do.
 */
import type { Db } from '../index';
import type { InboxView } from '../../shared/web/inboxConversations';
import type { InboxAccount, InboxFilter } from './inboxMembership';
import { starredFilter } from './inboxStarEvidence';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';
import { slackRelevantRoots } from '../chat/adapters/slack';
import { imessageRoots } from '../chat/adapters/imessage';

export type FilteredInboxView = Exclude<InboxView, 'all' | 'unread'>;

/*
 * Threads is the Chat feed's eligibility (Decision 8): a message is in it when it is the root or a reply of a
 * discussion `listChatThreads` lists, from the feed's own root statements (`threadRoots`). Slack: a relevant
 * discussion's parent (`ts`) and replies (`thread_ts`, `ts<>thread_ts`). Messages: a followed discussion's members.
 * Each subquery is uncorrelated, so SQLite reads it once per statement.
 */
const SLACK_FEED_ROOTS = `SELECT native,parentId FROM (${slackRelevantRoots()})`;
const THREAD_FEED_WHERE: Partial<Record<InboxAccount['source'], string>> = {
  slack: `((m.conversation_id,m.ts) IN (${SLACK_FEED_ROOTS}) OR (m.thread_ts IS NOT NULL AND m.ts<>m.thread_ts AND (m.conversation_id,m.thread_ts) IN (${SLACK_FEED_ROOTS})))`,
  // Accepted edge: when the followed parent is itself a reply, the feed shows the discussion from its top ancestor
  // (`discussionRoot`), which is not a member, so that ancestor resolves unavailable under Threads.
  imessage: `m.record_id IN (${imessageRoots(true)} SELECT members.id FROM roots JOIN members ON members.native=roots.native AND members.parentId=roots.parentId)`,
};

/** `account` is the one account being qualified: an Apple Mail view binds only that account's role mailboxes. */
/** `unread` narrows Starred alone (move-unread-starred-to-filters D2); the other views refuse it in the scope. */
export function inboxViewFilter(db: Db, account: InboxAccount, view: FilteredInboxView, unread = false): InboxFilter {
  const { source } = account;
  if (view === 'starred') return starredFilter(source, unread);
  // Only Slack and Messages conversations hold feed threads; WhatsApp and mail never do.
  // The Messages filter is a record-id list, so the account's time index is not walked for it.
  if (view === 'threads')
    return {
      unread: false,
      where: THREAD_FEED_WHERE[source] ?? '0',
      ...(source === 'imessage' ? { accountUnindexed: true } : {}),
    };
  if (source === 'gmail') return { unread: false, where: view === 'sent' ? 'm.provider_sent=1' : 'm.provider_draft=1' };
  if (source === 'outlook-mail')
    return {
      unread: false,
      where: view === 'sent' ? 'm.provider_sent=1 AND m.held=1' : 'm.provider_draft=1 AND m.held=1',
    };
  if (source === 'apple-mail')
    return {
      unread: false,
      where: 'm.mailbox_key IN (SELECT value FROM json_each(@roleMailboxes))',
      params: {
        roleMailboxes: JSON.stringify(appleMailRoleMailboxKeys(db, view === 'sent' ? 'sent' : 'drafts', [account.id])),
      },
    };
  // Chats hold no drafts of their own (local chat drafts are the outbox's, task 3.6).
  return { unread: false, where: view === 'sent' ? "m.direction='outgoing'" : '0' };
}
