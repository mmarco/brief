import { Button } from '../ui/button';
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle, type ListRange } from 'react-virtuoso';
import type { ChatHistoryRequest, ChatMessage } from '../../../../shared/web/chat';
import { useChatHistory } from '../../lib/useChatHistory';
import { ChatMessageView } from './ChatMessageView';
import { messageRunPosition } from './messageRuns';
import { useChatState } from '../../lib/chatState';
import { dayLabel, dayOf } from '../../lib/conversationLayout';
export function ChatHistoryList({
  request,
  inThread = false,
  autoFocus = true,
  visitId,
  contextOnly = false,
  selectedParentId,
}: {
  request: ChatHistoryRequest;
  inThread?: boolean;
  autoFocus?: boolean;
  visitId?: string | undefined;
  contextOnly?: boolean;
  selectedParentId?: string | null;
}): JSX.Element {
  const window = useChatHistory(request, visitId),
    messages = window.history?.messages ?? [],
    virtuoso = useRef<VirtuosoHandle>(null),
    root = useRef<HTMLDivElement>(null),
    initialFocus = useRef(false),
    focusOrigin = useRef<Element | null>(null),
    [visible, setVisible] = useState<string[]>([]),
    [threadListHeight, setThreadListHeight] = useState<number | null>(null),
    [readError, setReadError] = useState(''),
    [replyCounts, setReplyCounts] = useState<
      Record<string, { held: number; reported: number | null; incomplete: boolean }>
    >({}),
    [replyError, setReplyError] = useState(false),
    [replyRetry, setReplyRetry] = useState(0);
  const replyOwner = JSON.stringify([request, inThread, contextOnly]),
    activeReplyOwner = useRef(''),
    replyEpoch = useRef(0),
    requestedReplies = useRef(new Set<string>()),
    replyVersions = useRef(new Map<string, ChatMessage>());
  const explicitChoices = useRef(new Set<string>()),
    marked = useRef(new Set<string>()),
    { refresh } = useChatState();
  const visibleKey = visible.join('\u0000'),
    shown = useMemo(() => new Set(visible), [visibleKey]);
  useEffect(() => {
    activeReplyOwner.current = replyOwner;
    ++replyEpoch.current;
    requestedReplies.current.clear();
    replyVersions.current.clear();
    setReplyCounts({});
    setReplyError(false);
    return () => {
      ++replyEpoch.current;
    };
  }, [replyOwner]);
  useEffect(() => {
    const held = new Set(messages.map((message) => message.id));
    const removed = [...replyVersions.current.keys()].filter((id) => !held.has(id));
    for (const id of removed) {
      replyVersions.current.delete(id);
      requestedReplies.current.delete(id);
    }
    if (removed.length)
      setReplyCounts((previous) => {
        const next = { ...previous };
        removed.forEach((id) => delete next[id]);
        return next;
      });
    if (request.conversation.source !== 'imessage' || request.parentId || inThread || contextOnly || !messages.length)
      return;
    for (const message of messages) {
      const previous = replyVersions.current.get(message.id);
      if (previous === message) continue;
      replyVersions.current.set(message.id, message);
      requestedReplies.current.delete(message.id);
    }
    // Revalidation is not a zero reply count: keep the held discussion mounted
    // until current evidence replaces it, including after a local read choice.
    const pending = messages
      .filter((message) => !requestedReplies.current.has(message.id))
      .map((message) => message.id);
    if (!pending.length) return;
    const epoch = replyEpoch.current;
    for (let index = 0; index < pending.length; index += 50) {
      const ids = pending.slice(index, index + 50);
      const versions = new Map(ids.map((id) => [id, replyVersions.current.get(id)]));
      ids.forEach((id) => requestedReplies.current.add(id));
      void brief()
        .inboxChatHistory({
          scope: { source: 'imessage', accountId: request.conversation.accountId },
          recordId: ids[0]!,
          conversation: {
            source: 'imessage',
            accountId: request.conversation.accountId,
            identity: { kind: 'native', id: request.conversation.nativeConversationId },
          },
          ids,
          limit: 50,
        })
        .then((page) => {
          if (activeReplyOwner.current !== replyOwner || replyEpoch.current !== epoch) return;
          const current = Object.fromEntries(
            Object.entries(page.replies).filter(([id]) => versions.get(id) === replyVersions.current.get(id)),
          );
          if (Object.keys(current).length) setReplyCounts((previous) => ({ ...previous, ...current }));
        })
        .catch(() => {
          if (activeReplyOwner.current !== replyOwner || replyEpoch.current !== epoch) return;
          const current = ids.filter((id) => versions.get(id) === replyVersions.current.get(id));
          current.forEach((id) => requestedReplies.current.delete(id));
          if (current.length) setReplyError(true);
        });
    }
  }, [messages, replyOwner, replyRetry, inThread, contextOnly]);
  const range = useCallback(
    (range: ListRange) => {
      const ids = messages
        .slice(Math.max(0, range.startIndex - window.firstIndex), range.endIndex - window.firstIndex + 1)
        .map((m) => m.id);
      setVisible((previous) => (previous.join('\u0000') === ids.join('\u0000') ? previous : ids));
      if (ids[0] && initialFocus.current) {
        const scroller = root.current?.querySelector<HTMLElement>('.chat-history__list');
        const row = [...(root.current?.querySelectorAll<HTMLElement>('[data-chat-record]') ?? [])].find(
          (node) => node.dataset.chatRecord === ids[0],
        );
        window.focus(
          ids[0],
          row && scroller ? row.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0,
        );
      }
    },
    [messages, window.firstIndex],
  );
  useEffect(() => {
    if (contextOnly || inThread) return;
    const ids = messages
      .filter((m) => shown.has(m.id) && m.unread && !marked.current.has(m.id))
      .map((m) => m.id)
      .slice(0, 50);
    if (!ids.length) return;
    const timer = setTimeout(() => {
      const unchosen = ids.filter((id) => !marked.current.has(id));
      if (!unchosen.length) return;
      unchosen.forEach((id) => marked.current.add(id));
      void brief()
        .markChatRecords(unchosen, true)
        .catch(() => {
          unchosen.forEach((id) => {
            if (!explicitChoices.current.has(id)) marked.current.delete(id);
          });
          setReadError('Could not mark displayed messages read.');
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [visibleKey, messages, contextOnly, inThread]);
  useEffect(() => {
    if (!window.history || initialFocus.current || !messages.length) return;
    if (!focusOrigin.current) focusOrigin.current = document.activeElement;
    const selected = window.focusId ?? request.aroundId,
      index = messages.findIndex((m) => m.id === selected);
    if (index >= 0) virtuoso.current?.scrollToIndex({ index, align: request.aroundId ? 'center' : 'start' });
    let remaining = 40,
      frame = 0;
    const focus = (): void => {
      const node = [...(root.current?.querySelectorAll<HTMLElement>('[data-chat-record]') ?? [])].find(
        (n) => n.dataset.chatRecord === selected,
      );
      if (node) {
        const shouldFocus =
          autoFocus &&
          (request.aroundId || document.activeElement === document.body) &&
          (document.activeElement === focusOrigin.current || document.activeElement === document.body);
        if (shouldFocus) {
          node.focus({ preventScroll: true });
          if (document.activeElement === node) initialFocus.current = true;
          else if (--remaining > 0) frame = requestAnimationFrame(focus);
        } else initialFocus.current = true;
      } else if (--remaining > 0) frame = requestAnimationFrame(focus);
    };
    frame = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(frame);
  }, [window.history]);
  const currentIndex = messages.findIndex((m) => m.id === (window.focusId ?? request.aroundId));
  const days = useMemo(() => {
    if (inThread) return [];
    const clock = { now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    let previous: string | null | undefined;
    const compactDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    return messages.map(({ timestamp, conversation }) => {
      const day = dayOf({ timestamp, allDay: false }, clock.timeZone);
      const label =
        day === previous
          ? null
          : conversation.source === 'imessage'
            ? dayLabel(day, clock)
            : compactDate.format(timestamp);
      previous = day;
      return label;
    });
  }, [messages, inThread]);
  const slackThread = inThread && !contextOnly && request.conversation.source === 'slack';
  const firstSlackReply = slackThread ? messages.find((message) => message.nativeId !== request.parentId)?.id : null;
  const replyTotal = window.history ? Math.max(0, window.history.total - Number(window.history.parentImported)) : 0;
  return (
    <div
      className={`chat-history${inThread && !contextOnly ? ' chat-history--bounded-thread' : ''}`}
      ref={root}
      tabIndex={-1}
      data-message-action-scope
      onClickCapture={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-chat-record]')?.dataset.chatRecord;
        if (id) window.focus(id);
      }}
      onFocusCapture={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-chat-record]')?.dataset.chatRecord;
        if (id) window.focus(id);
      }}
      data-testid={inThread ? 'chat-thread-history' : 'chat-history'}
    >
      {window.loading && <p role="status">Loading imported messages…</p>}
      {window.error && (
        <div role="alert">
          <p>{window.error}</p>
          <Button onClick={() => void window.refresh()}>Retry</Button>
        </div>
      )}
      {window.arrivals && (
        <Button
          className="chat-new-messages"
          onClick={() => {
            initialFocus.current = false;
            void window.refresh();
          }}
        >
          New messages · Refresh latest
        </Button>
      )}
      {readError && (
        <p role="alert">
          {readError}{' '}
          <Button
            onClick={() => {
              setReadError('');
              marked.current = new Set(explicitChoices.current);
              refresh();
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {replyError && (
        <p role="alert">
          Held reply counts are unavailable.{' '}
          <Button
            onClick={() => {
              setReplyError(false);
              setReplyRetry((value) => value + 1);
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {window.history && !messages.length && (
        <p className="chat-empty">No imported messages in this conversation window.</p>
      )}
      {window.history && inThread && (!window.history.parentImported || window.history.incompleteContext) && (
        <p className="chat-missing-context">
          {!window.history.parentImported ? 'The parent message is outside the imported history. ' : ''}
          {window.history.incompleteContext
            ? 'Some replies or ancestors are not imported. Only held messages are shown.'
            : ''}
        </p>
      )}
      {messages.length > 0 && (
        <Virtuoso
          ref={virtuoso}
          className="chat-history__list"
          style={
            inThread && !contextOnly
              ? { height: threadListHeight === null ? 'min(60vh, 600px)' : threadListHeight }
              : undefined
          }
          data={messages}
          firstItemIndex={window.firstIndex}
          initialTopMostItemIndex={{
            index: Math.max(0, currentIndex),
            align: 'start',
            offset: -(window.viewportOffset ?? 0),
          }}
          computeItemKey={(_, message) => message.id}
          followOutput={false}
          rangeChanged={range}
          increaseViewportBy={inThread ? 128 : 0}
          {...(inThread && !contextOnly
            ? { totalListHeightChanged: (height: number) => setThreadListHeight(height) }
            : {})}
          components={{
            Header: () =>
              slackThread && !window.history?.olderCursor ? null : (
                <div className="chat-history__boundary">
                  {window.history?.olderCursor ? (
                    <Button disabled={window.busy} onClick={() => void window.load('older')}>
                      {window.busy ? 'Loading…' : 'Load older'}
                    </Button>
                  ) : (
                    <span className="chat-history__start-label">Start of imported history</span>
                  )}
                  <span className="chat-history__import-count">
                    {messages.length.toLocaleString()} of {window.history?.total.toLocaleString()} imported messages
                  </span>
                </div>
              ),
            Footer: () =>
              window.history?.newerCursor ? (
                <div className="chat-history__boundary">
                  <Button disabled={window.busy} onClick={() => void window.load('newer')}>
                    Load later
                  </Button>
                </div>
              ) : null,
          }}
          itemContent={(_, message) => {
            const index = messages.indexOf(message);
            return (
              <>
                {days[index] && (
                  <div className="reader-chat-day chat-history__day">
                    <span>{days[index]}</span>
                  </div>
                )}
                {message.id === firstSlackReply && (
                  <div className="chat-thread-pane__reply-count">
                    {replyTotal} {replyTotal === 1 ? 'reply' : 'replies'}
                  </div>
                )}
                <ChatMessageView
                  message={message}
                  runPosition={messageRunPosition(messages, index, request.aroundId)}
                  current={!contextOnly && (message.id === request.aroundId || message.nativeId === selectedParentId)}
                  inboxContext={contextOnly}
                  inThread={inThread}
                  // The bounded thread pane has the thread field; an expanded discussion in a history has none.
                  threadField={inThread && !contextOnly}
                  displayed={shown.has(message.id)}
                  discussion={activeReplyOwner.current === replyOwner ? replyCounts[message.id] : undefined}
                  renderDiscussion={(parentId) => (
                    <ChatHistoryList
                      request={{ conversation: message.conversation, parentId, limit: 25 }}
                      inThread
                      autoFocus={false}
                      contextOnly
                    />
                  )}
                  onReadChoice={(id) => {
                    explicitChoices.current.add(id);
                    marked.current.add(id);
                  }}
                />
              </>
            );
          }}
        />
      )}
    </div>
  );
}
