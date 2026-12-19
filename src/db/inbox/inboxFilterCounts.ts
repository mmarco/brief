/**
 * One count read for the sidebar and the source menu (inbox-filters, Decision 4): per visible account, every view's
 * count. Mail and WhatsApp accounts hold no threads, so they issue no thread-count read (ruling K19); Slack, iMessage
 * and Teams do.
 */
import type { Db } from '../index';
import type { InboxFilterAccountCount } from '../../shared/web/inboxConversations';
import { inboxMemberCounts, visibleInboxAccounts } from './inboxMembership';
import { inboxGroupCounts } from './inboxConversations';
import { inboxOutboxCounts } from './inboxOutbox';
import { countChatThreads } from '../chat/chatThreads';

export function inboxFilterCounts(db: Db, now = Date.now()): InboxFilterAccountCount[] {
  return db.transaction(() => {
    const members = new Map(inboxMemberCounts(db, now).map((c) => [c.accountId, c]));
    const starred = new Map(
      inboxGroupCounts(db, { view: 'starred' }, now).map((c) => [c.accountId, c.conversationCount]),
    );
    return visibleInboxAccounts(db).map((account): InboxFilterAccountCount => {
      const outbox = inboxOutboxCounts(db, account);
      return {
        accountId: account.id,
        source: account.source,
        all: members.get(account.id)?.all ?? 0,
        unread: members.get(account.id)?.unread ?? 0,
        threadsWithNewReplies:
          account.source === 'slack' || account.source === 'imessage' || account.source === 'teams'
            ? countChatThreads(db, {
                scope: { sources: [account.source], accountIds: [account.id] },
                unreadReplies: true,
              })
            : 0,
        starred: starred.get(account.id) ?? 0,
        drafts: outbox.drafts,
        sent: outbox.sent,
      };
    });
  })();
}
