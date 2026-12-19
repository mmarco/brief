import { PaneMediaPreview } from '../content-detail/PaneMediaPreview';
/**
 * Threads in the Inbox list pane (consolidate-inbox-filters, inbox-filters "Threads in Inbox follows the source
 * choice"): the chat-catch-up relevant-discussion feed for the Slack, Messages and Teams accounts within the Inbox
 * source choice. A choice holding none (Email only, one mail source, WhatsApp alone) shows its empty state and reads
 * nothing. A thread opens its root record in the Inbox reader (`onOpen`), never a Chat page.
 */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  CHAT_THREAD_PAGE_SIZE,
  type ChatScope,
  type ChatSource,
  type ChatThread,
  type ChatThreadPage,
} from '../../../../shared/web/chat';
import { inboxChoiceKey, inboxChoiceSources, type InboxSourceChoice } from '../../../../shared/web/inboxConversations';
import { brief } from '../../lib/brief.js';
import { useChatState } from '../../lib/chatState';
import { useListVisit } from '../../lib/useCursorPages';
import { useInboxListPages } from '../../hooks/useInboxListPages';
import { ChatThreadFeed } from '../chat/ChatThreadFeed';
import { PageControls } from '../PageControls';
import { Button } from '../ui/button';

/** The sources whose conversations hold feed threads; WhatsApp replies are quotes and mail threads stay whole. */
const THREAD_SOURCES = ['slack', 'imessage', 'teams'] as const satisfies readonly ChatSource[];

/** The Chat scope Threads reads under an Inbox choice: its Slack, Messages and Teams sources and its account; null when none. */
export function chatScopeOfChoice(choice: InboxSourceChoice): ChatScope | null {
  const included = inboxChoiceSources(choice);
  const sources = THREAD_SOURCES.filter((source) => included.includes(source));
  if (!sources.length) return null;
  return { sources: [...sources], accountIds: choice.kind === 'source' && choice.accountId ? [choice.accountId] : [] };
}

export function InboxThreadsView({
  choice,
  onChoose,
  onOpen,
  refreshes = 0,
}: {
  choice: InboxSourceChoice;
  onChoose(choice: InboxSourceChoice): void;
  onOpen(thread: ChatThread, recordId: string): void;
  /** The toolbar's Refresh count: each new value re-reads page 1. */
  refreshes?: number;
}): JSX.Element {
  const scope = chatScopeOfChoice(choice);
  if (!scope)
    return inboxChoiceSources(choice).includes('whatsapp') ? (
      <p className="brief-inbox__empty">WhatsApp replies are quotes. Read them within the conversation.</p>
    ) : (
      <div className="brief-inbox__empty brief-inbox__threads-empty">
        <p>Mail threads stay together in their conversation in Inbox.</p>
        <Button variant="secondary" size="compact" onClick={() => onChoose({ kind: 'group', group: 'messaging' })}>
          Show Messaging only
        </Button>
      </div>
    );
  return <ThreadsFeed choice={choice} scope={scope} onOpen={onOpen} refreshes={refreshes} />;
}

/** The feed's pages (`chatThreads`), its mention-coverage notes and cards, as the Chat Threads page showed them. */
function ThreadsFeed({
  choice,
  scope,
  onOpen,
  refreshes,
}: {
  choice: InboxSourceChoice;
  scope: ChatScope;
  onOpen(thread: ChatThread, recordId: string): void;
  refreshes: number;
}): JSX.Element {
  const location = useLocation();
  const visit = useListVisit();
  const { revision, summaries } = useChatState();
  const pages = useInboxListPages<ChatThread, ChatThreadPage>({
    key: `threads|${inboxChoiceKey(choice)}`,
    enabled: true,
    historyKey: location.key,
    visit,
    // A follow or unfollow moves the feed; a favorite does not.
    chatKinds: ['follow'],
    read: async (cursor, lane = 'foreground') => {
      const page = await (lane === 'background' ? brief('background') : brief()).chatThreads({
        scope,
        ...(cursor ? { cursor } : {}),
      });
      return { items: page.items, nextCursor: page.nextCursor, meta: page };
    },
  });
  const refreshed = useRef(refreshes);
  useEffect(() => {
    if (refreshed.current === refreshes) return;
    refreshed.current = refreshes;
    pages.refresh({ fromStart: true });
  }, [refreshes]);
  const page = pages.meta;
  // An account being deleted never shows its threads.
  const threads = pages.rows.filter(
    (thread) => !summaries.some((value) => value.accountId === thread.accountId && value.phase === 'cleanup-pending'),
  );
  return (
    <div className="brief-inbox__threads" data-testid="inbox-threads">
      <PaneMediaPreview readerKey={JSON.stringify([scope, pages.index])}>
        <div className="brief-inbox__threads-scroll">
          {pages.stale ? (
            <p role="status">
              Source changed.{' '}
              <Button variant="ghost" size="compact" onClick={() => pages.refresh({ fromStart: true })}>
                Refresh
              </Button>{' '}
              to update this list.
            </p>
          ) : null}
          {pages.error ? (
            <p role="alert">
              Threads are unavailable.{' '}
              <Button variant="ghost" size="compact" onClick={pages.retry}>
                Retry
              </Button>
            </p>
          ) : null}
          {!pages.loaded && !pages.error ? <p role="status">Loading Threads…</p> : null}
          {page?.mentionCoverage
            ?.filter((coverage) => coverage.unknown > 0)
            .map((coverage) => (
              <p className="chat-missing-context" key={coverage.accountId}>
                {summaries.find((value) => value.accountId === coverage.accountId)?.label ?? 'Slack'}:{' '}
                {coverage.pending
                  ? 'Checking older Slack mention evidence.'
                  : 'Some older Slack broadcast evidence is unavailable.'}{' '}
                {coverage.unknown.toLocaleString()} held messages have unknown broadcast evidence.
              </p>
            ))}
          {pages.loaded && !pages.error && pages.rows.length === 0 ? (
            <p className="brief-inbox__empty">
              {pages.index > 0
                ? 'The threads on this page have moved or are no longer relevant.'
                : 'No relevant held discussions for this selection.'}
            </p>
          ) : null}
          {pages.loaded ? (
            <ChatThreadFeed
              key={JSON.stringify(scope)}
              threads={threads}
              scope={scope}
              revision={revision}
              onOpen={onOpen}
            />
          ) : null}
        </div>
        {pages.loaded ? (
          <PageControls
            index={pages.index}
            pageSize={CHAT_THREAD_PAGE_SIZE}
            rowCount={pages.rows.length}
            total={page?.total ?? null}
            hasPrevious={pages.hasPrevious}
            hasNext={pages.hasNext}
            loading={pages.loading}
            onPrevious={pages.previous}
            onNext={pages.next}
            label="Threads"
            noun="threads"
          />
        ) : null}
      </PaneMediaPreview>
    </div>
  );
}
