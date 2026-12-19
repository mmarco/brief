import { Button, InlineAction } from '../ui/button';
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import {
  conversationHref,
  THREAD_REASON_LABELS,
  type ChatThread,
  type ChatThreadExcerpt,
  type ChatMessage,
  type ChatScope,
} from '../../../../shared/web/chat';
import { ChatMessageView } from './ChatMessageView';
import { messageRunPosition } from './messageRuns';
import { ChatSourceLogo } from './ChatSourceLogo';
import { conversationIcon } from './ChatRail';
import { Icon } from '../ui/Icon';
import { ThreadFollowButton } from './ThreadFollowButton';
import { ConversationImportGap } from '../content-detail/ImportIssueView';
export const threadCardKey = (
  thread: Pick<ChatThread, 'source' | 'accountId' | 'nativeConversationId' | 'parentId'> & { followTargetId?: string },
): string =>
  JSON.stringify([
    thread.source,
    thread.accountId,
    thread.nativeConversationId,
    thread.followTargetId ?? thread.parentId,
  ]);
export function ChatThreadCard({
  thread,
  scope,
  excerpt,
  error,
  onVisible,
  onRetry,
  onOpen,
}: {
  thread: ChatThread;
  scope: ChatScope;
  excerpt?: ChatThreadExcerpt | undefined;
  error?: string | undefined;
  onVisible: (key: string, visible: boolean) => void;
  onRetry: () => void;
  /** Opens the thread's root record (its original, else its first latest reply) instead of linking to Chat. */
  onOpen?: ((thread: ChatThread, recordId: string) => void) | undefined;
}): JSX.Element {
  const virtual = useRef<VirtuosoHandle>(null),
    root = useRef<HTMLElement>(null),
    gap = useRef<HTMLButtonElement>(null),
    [expanded, setExpanded] = useState(false),
    [messages, setMessages] = useState<ChatMessage[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState(''),
    ticket = useRef(0),
    // Focus frames still to run; an unmounted card cancels them, so none runs against a card that is gone.
    frames = useRef(new Set<number>());
  const nextFrame = (run: () => void): void => {
    let id = 0,
      ran = false;
    id = requestAnimationFrame(() => {
      ran = true;
      frames.current.delete(id);
      run();
    });
    if (!ran) frames.current.add(id);
  };
  useEffect(
    () => () => {
      for (const id of frames.current) cancelAnimationFrame(id);
      frames.current.clear();
    },
    [],
  );
  const key = threadCardKey(thread);
  // The root record only an excerpt names: until it arrives the card has nothing to open.
  const rootId = excerpt?.original?.id ?? excerpt?.latest[0]?.id;
  const open = onOpen ? (): void => void (rootId && onOpen(thread, rootId)) : null;
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) =>
        onVisible(
          key,
          entries.some((e) => e.isIntersecting),
        ),
      { root: node.closest('.chat-page-content'), rootMargin: '0px' },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      onVisible(key, false);
      ++ticket.current;
    };
  }, [key]);
  const anchor = useRef<string | null>(null);
  useEffect(() => {
    ++ticket.current;
    setBusy(false);
    setFailure('');
    if (!excerpt) {
      anchor.current = anchor.current ?? messages[0]?.id ?? null;
      return;
    }
    if (expanded) void restore();
    else {
      setMessages([]);
      setCursor(null);
    }
  }, [excerpt]);
  const load = async (older = false): Promise<void> => {
    if (!excerpt || busy) return;
    if (older) anchor.current = anchor.current ?? messages[0]?.id ?? null;
    const current = ++ticket.current;
    setBusy(true);
    setFailure('');
    setExpanded(true);
    try {
      const result = await brief().chatThreadReplies({
        scope,
        discussion: excerpt.discussion,
        excerptGeneration: excerpt.generation,
        ...(older && cursor ? { cursor } : {}),
        limit: 50,
      });
      if (ticket.current !== current) return;
      setMessages((prior) => (older ? [...result.messages, ...prior] : result.messages));
      setCursor(result.olderCursor);
    } catch (err) {
      if (ticket.current !== current) return;
      if (err instanceof Error && err.message.includes('chat-thread-stale')) {
        setMessages([]);
        setExpanded(false);
        onRetry();
      } else setFailure('Replies are unavailable.');
    } finally {
      if (ticket.current === current) setBusy(false);
    }
  };
  const restore = async (): Promise<void> => {
    if (!excerpt) return;
    const current = ++ticket.current,
      wanted = anchor.current ?? messages[0]?.id;
    setBusy(true);
    setMessages([]);
    setCursor(null);
    try {
      let older: string | undefined,
        loaded: ChatMessage[] = [];
      do {
        const page = await brief('background').chatThreadReplies({
          scope,
          discussion: excerpt.discussion,
          excerptGeneration: excerpt.generation,
          ...(older ? { cursor: older } : {}),
          limit: 50,
        });
        if (ticket.current !== current) return;
        loaded = [...page.messages, ...loaded];
        older = page.olderCursor ?? undefined;
        setMessages(loaded);
        setCursor(older ?? null);
      } while (wanted && older && !loaded.some((m) => m.id === wanted));
      if (wanted)
        virtual.current?.scrollToIndex({
          index: Math.max(
            0,
            loaded.findIndex((m) => m.id === wanted),
          ),
          align: 'start',
        });
      // Matched by dataset, not a selector, so a record ID needs no escaping.
      if (wanted)
        nextFrame(() =>
          [...(root.current?.querySelectorAll<HTMLElement>('[data-chat-record]') ?? [])]
            .find((node) => node.dataset.chatRecord === wanted)
            ?.focus({ preventScroll: true }),
        );
    } catch {
      if (ticket.current === current) setFailure('Replies changed. Retry to load the current interval.');
    } finally {
      if (ticket.current === current) setBusy(false);
    }
  };
  const collapse = (): void => {
    ++ticket.current;
    setExpanded(false);
    setMessages([]);
    setCursor(null);
    setBusy(false);
    setFailure('');
    nextFrame(() => gap.current?.focus({ preventScroll: true }));
  };
  return (
    <article
      ref={root}
      onFocusCapture={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-chat-record]')?.dataset.chatRecord;
        if (id && messages.some((m) => m.id === id)) anchor.current = id;
      }}
      className="chat-list-card chat-thread-card"
      data-testid="chat-thread-card"
    >
      <header className="chat-thread-card__header">
        <Icon name={conversationIcon(thread.conversation.kind)} size={20} />
        {open ? (
          <button type="button" className="chat-thread-card__title" disabled={!rootId} onClick={open}>
            <strong>{thread.conversation.label}</strong>
          </button>
        ) : (
          <Link
            className="chat-thread-card__title"
            to={conversationHref(thread.conversation, undefined, thread.parentId)}
          >
            <strong>{thread.conversation.label}</strong>
          </Link>
        )}
        <span className="chat-thread-card__source">
          <ChatSourceLogo source={thread.source} />
          <span className="chat-thread-account">{thread.conversation.coverage?.label}</span>
        </span>
      </header>
      <div className="chat-thread-card__surface">
        {!excerpt && !error && (
          <p className="chat-thread-card__status" role="status">
            Loading thread messages…
          </p>
        )}
        {error && (
          <p className="chat-thread-card__status" role="alert">
            {error}{' '}
            <Button variant="secondary" size="compact" onClick={onRetry}>
              Retry
            </Button>
          </p>
        )}
        {excerpt && (
          <div className="chat-thread-card__messages">
            {excerpt.original ? (
              <ChatMessageView message={excerpt.original} inThread feed />
            ) : (
              <div className="chat-missing-context">
                <p>The original message is outside the imported history.</p>
                <ConversationImportGap source={thread.source} missing="Original message" />
              </div>
            )}
            {excerpt.hidden > 0 && (
              <div className="chat-thread-gap">
                <InlineAction
                  ref={gap}

                  aria-expanded={expanded}
                  aria-controls={`middle-${excerpt.generation}`}
                  onClick={() => (expanded ? collapse() : void load())}
                >
                  <span>
                    {expanded
                      ? 'Show less'
                      : `Show ${excerpt.hidden} more ${excerpt.hidden === 1 ? 'reply' : 'replies'}`}
                  </span>
                  <Icon name={expanded ? 'expand_less' : 'expand_more'} size={18} />
                </InlineAction>
              </div>
            )}
            {expanded && (
              <div id={`middle-${excerpt.generation}`} className="chat-thread-middle">
                {cursor && (
                  <Button variant="secondary" size="compact" disabled={busy} onClick={() => void load(true)}>
                    Load older replies
                  </Button>
                )}
                {busy && <p role="status">Loading replies…</p>}
                {failure && (
                  <p role="alert">
                    {failure}{' '}
                    <Button variant="secondary" size="compact" onClick={() => void load(!!messages.length)}>
                      Retry
                    </Button>
                  </p>
                )}
                {messages.length > 50 ? (
                  <div className="chat-thread-middle__viewport">
                    <Virtuoso
                      ref={virtual}
                      initialTopMostItemIndex={Math.max(
                        0,
                        messages.findIndex((m) => m.id === anchor.current),
                      )}
                      className="chat-thread-middle__virtual"
                      data={messages}
                      firstItemIndex={100000 - messages.length}
                      rangeChanged={(range) => {
                        if (!busy)
                          anchor.current =
                            messages[Math.max(0, range.startIndex - (100000 - messages.length))]?.id ?? anchor.current;
                      }}
                      computeItemKey={(_, message) => message.id}
                      followOutput={false}
                      itemContent={(_, message) => (
                        <ChatMessageView
                          message={message}
                          runPosition={messageRunPosition(messages, messages.indexOf(message))}
                          inThread
                          feed
                        />
                      )}
                    />
                  </div>
                ) : (
                  messages.map((message, index) => (
                    <ChatMessageView
                      key={message.id}
                      message={message}
                      runPosition={messageRunPosition(messages, index)}
                      inThread
                      feed
                    />
                  ))
                )}
              </div>
            )}
            {excerpt.latest.length > 0 && (
              <div className="chat-thread-tail">
                {excerpt.latest.map((message, index) => (
                  <ChatMessageView
                    key={message.id}
                    message={message}
                    runPosition={messageRunPosition(excerpt.latest, index)}
                    inThread
                    feed
                  />
                ))}
              </div>
            )}
            {excerpt.incomplete && (
              <p className="chat-missing-context">
                Only held messages are shown; some original context is unavailable.
              </p>
            )}
          </div>
        )}
        {!expanded && failure && (
          <p className="chat-thread-card__status" role="alert">
            {failure}
          </p>
        )}
        <footer className="chat-thread-card__footer">
          {thread.reasons.length > 0 && (
            <span className="chat-thread-card__reasons" data-testid="chat-thread-reasons">
              {thread.reasons.map((reason) => THREAD_REASON_LABELS[reason]).join(' · ')}
            </span>
          )}
          <span>
            {thread.replies} held replies · {thread.unread} unread
          </span>
          {open ? (
            <InlineAction type="button" disabled={!rootId} onClick={open}>
              Open discussion
              <Icon name="arrow_forward" size={18} />
            </InlineAction>
          ) : (
            <Link to={conversationHref(thread.conversation, undefined, thread.parentId)}>
              Open discussion
              <Icon name="arrow_forward" size={18} />
            </Link>
          )}
          {(thread.source === 'imessage' || thread.source === 'slack') && (
            // A listed discussion is shown, so its card offers Unfollow; a commit moves the feed and the badge.
            <ThreadFollowButton
              discussion={{
                source: thread.source,
                accountId: thread.accountId,
                nativeConversationId: thread.nativeConversationId,
                parentId: thread.followTargetId ?? thread.parentId,
              }}
              followed
            />
          )}
        </footer>
      </div>
    </article>
  );
}
