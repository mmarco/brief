import { useEffect, useState } from 'react';
import { brief } from '../lib/brief.js';
import type { InboxConversationTarget, StarOrigin } from '../../../shared/web/inboxConversations';

/**
 * A conversation's stars as the reader shows them: its origins, the control's state (a star of any origin,
 * unify-inbox-stars D1) and the source origins a Brief-local "not starred" choice hides.
 */
export interface ReaderStars {
  stars: StarOrigin[];
  starred: boolean;
  hiddenStars?: StarOrigin[];
}
const readerStarsOf = (from: Pick<InboxConversationTarget, 'stars' | 'starred' | 'hiddenStars'>): ReaderStars => ({
  stars: from.stars,
  starred: from.starred,
  ...(from.hiddenStars ? { hiddenStars: from.hiddenStars } : {}),
});
import { freshInboxRead } from './useInboxConversationPages';

/**
 * The reader's stars for its target (consolidate-inbox-filters "Brief stars stay in Brief"): the listed row's when
 * it is shown (a re-read list carries a star placed from the row or the Chat rail), else the target's own, read
 * again on every Brief star (an Inbox change) or Chat Favorite of its account. So a conversation that leaves the
 * list (Unread once it is read, another page) keeps the star stored for it, never the one its target first had.
 */
export function useReaderStars(
  target: InboxConversationTarget | null,
  listed: ReaderStars | undefined,
): ReaderStars | undefined {
  const [fresh, setFresh] = useState<{ target: InboxConversationTarget; stars: ReaderStars } | null>(null);
  useEffect(() => {
    if (!target) return;
    let live = true;
    const reread = (accountIds: readonly string[]): void => {
      if (accountIds.length && !accountIds.includes(target.conversation.accountId)) return;
      void freshInboxRead(() =>
        brief().resolveInboxConversationTarget({
          scope: target.scope,
          recordId: target.recordId,
          conversation: target.conversation,
          ...(target.qualifying ? {} : { context: true }),
        }),
      ).then(
        (again) => {
          if (live && again && again.key === target.key) setFresh({ target, stars: readerStarsOf(again) });
        },
        () => undefined, // The reader shows its own failure; the last stars stay.
      );
    };
    const offInbox = brief().onInboxLocalChanged?.((change) => {
      if (change.kind === 'stars') reread(change.accountIds);
    });
    const offChat = brief().onChatLocalChanged?.((change) => {
      if (change.kind === 'favorites') reread(change.accountIds);
    });
    return () => {
      live = false;
      offInbox?.();
      offChat?.();
    };
  }, [target]);
  if (!target) return undefined;
  return listed ?? (fresh?.target === target ? fresh.stars : readerStarsOf(target));
}
