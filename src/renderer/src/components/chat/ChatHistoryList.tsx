import { Button } from '../ui/button';
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Virtuoso, type FlatIndexLocationWithAlign, type VirtuosoHandle, type ListRange } from 'react-virtuoso';
import type { ChatHistory, ChatHistoryRequest, ChatMessage } from '../../../../shared/web/chat';
import { useChatHistory } from '../../lib/useChatHistory';
import { ChatMessageView } from './ChatMessageView';
import {
  albumLayout,
  albumRecordIds,
  albumRowKey,
  messageRunPosition,
  spanRunPosition,
  type AlbumLayout,
  type AlbumRow,
} from './messageRuns';
import { useRowFirstIndex } from '../../lib/useRowFirstIndex';
import { useChatState } from '../../lib/chatState';
import { dayLabel, dayOf } from '../../lib/conversationLayout';
import { ConversationImportGap } from '../content-detail/ImportIssueView';
import { placeConversationSends, type ConversationSend } from '../../lib/useConversationSends';
import { PendingSendView } from './PendingSendView';

type HistoryItem =
  { kind: 'message'; message: ChatMessage; index: number; album?: AlbumRow } | { kind: 'send'; send: ConversationSend };
const NO_SENDS: readonly ConversationSend[] = [];

/** The row's stable key: an album keeps its key while older members join above its first one. */
function itemKey(item: HistoryItem): string {
  if (item.kind === 'send') return `send:${item.send.source}:${item.send.partId}`;
  return item.album ? albumRowKey(item.album) : item.message.id;
}
/** The records one row shows: an album row shows each member and each member's HD copy. */
function itemRecords(item: HistoryItem): string[] {
  if (item.kind === 'send') return [];
  return item.album ? albumRecordIds(item.album) : [item.message.id];
}

/**
 * The imported messages with each pending send at its dispatch time (messaging-polish D4). A send outside the loaded
 * window waits until that part of the history is loaded, so it never shows beside messages from another time.
 */
function historyItems(
  messages: ChatMessage[],
  pending: readonly ConversationSend[],
  history: Pick<ChatHistory, 'olderCursor' | 'newerCursor'> | null,
  albums: AlbumLayout,
): HistoryItem[] {
  const first = messages[0]?.timestamp,
    last = messages.at(-1)?.timestamp;
  const sends = pending.filter(
    (send) =>
      (!history?.olderCursor || first === undefined || send.dispatchedAt >= first) &&
      (!history?.newerCursor || last === undefined || send.dispatchedAt <= last),
  );
  const items: HistoryItem[] = [];
  let next = 0;
  messages.forEach((message, index) => {
    if (albums.hidden.has(message.id)) return;
    while (next < sends.length && sends[next]!.dispatchedAt < message.timestamp)
      items.push({ kind: 'send', send: sends[next++]! });
    const album = albums.rows.get(message.id);
    items.push({ kind: 'message', message, index, ...(album ? { album } : {}) });
  });
  while (next < sends.length) items.push({ kind: 'send', send: sends[next++]! });
  return items;
}
export function ChatHistoryList({
  request,
  inThread = false,
  autoFocus = true,
  visitId,
  contextOnly = false,
  selectedParentId,
  sends = NO_SENDS,
  renderSendState,
}: {
  request: ChatHistoryRequest;
  inThread?: boolean;
  autoFocus?: boolean;
  visitId?: string | undefined;
  contextOnly?: boolean;
  selectedParentId?: string | null;
  /** The user's sends to this conversation or thread, oldest first (useConversationSends). Context rows show none. */
  sends?: readonly ConversationSend[];
  /** The delivery state under one send, with its actions. */
  renderSendState?: ((send: ConversationSend) => ReactNode) | undefined;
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
  // A send whose native identity matches an imported message attaches to it; the rest show at their dispatch time.
  const placed = useMemo(
    () => placeConversationSends(contextOnly ? NO_SENDS : sends, messages),
    [sends, messages, contextOnly],
  );
  const albums = useMemo(() => albumLayout(messages), [messages]);
  const items = useMemo(
    () => historyItems(messages, placed.pending, window.history, albums),
    [messages, placed, window.history, albums],
  );
  // An album draws several messages in 1 row, so Virtuoso's first index follows the rows (useRowFirstIndex).
  const firstIndex = useRowFirstIndex(items, itemKey, window.firstIndex);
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
      const ids = items
        .slice(Math.max(0, range.startIndex - firstIndex), range.endIndex - firstIndex + 1)
        .flatMap(itemRecords);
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
    [items, firstIndex],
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
  const selected = window.focusId ?? request.aroundId;
  // A member of an album, or its HD copy, opens and focuses at the album's row.
  const selectedRow = selected === undefined ? undefined : (albums.leadOf.get(selected) ?? selected);
  // A fresh open at the newest message ends with any send after it, so the newest send is in view.
  const atEnd =
    !request.aroundId &&
    window.viewportOffset === undefined &&
    items.length > 0 &&
    (messages.length === 0 || selected === messages.at(-1)?.id);
  const currentIndex = atEnd
    ? items.length - 1
    : items.findIndex((item) => item.kind === 'message' && item.message.id === selectedRow);
  const openingPosition: FlatIndexLocationWithAlign = {
    index: Math.max(0, currentIndex),
    align:
      window.viewportOffset !== undefined
        ? 'start'
        : request.aroundId
          ? 'center'
          : inThread || contextOnly
            ? 'start'
            : 'end',
    offset: window.viewportOffset ? -window.viewportOffset : 0,
  };
  useEffect(() => {
    if (!window.history || initialFocus.current || !messages.length) return;
    if (!focusOrigin.current) focusOrigin.current = document.activeElement;
    if (currentIndex >= 0) virtuoso.current?.scrollToIndex(openingPosition);
    let remaining = 40,
      frame = 0;
    const focus = (): void => {
      const node = [...(root.current?.querySelectorAll<HTMLElement>('[data-chat-record]') ?? [])].find(
        (n) => n.dataset.chatRecord === selectedRow,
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
  // A send the user just made shows last and comes into view, as a sent message does. A history opened at one exact
  // message stays there.
  const shownSends = useRef(new Set<string>());
  const lastItem = items.at(-1);
  const lastSend = lastItem?.kind === 'send' ? `${lastItem.send.source}:${lastItem.send.partId}` : null;
  useEffect(() => {
    const fresh = !!lastSend && !shownSends.current.has(lastSend);
    for (const item of items)
      if (item.kind === 'send') shownSends.current.add(`${item.send.source}:${item.send.partId}`);
    if (fresh && !request.aroundId) virtuoso.current?.scrollToIndex({ index: 'LAST', align: 'end' });
  }, [lastSend]);
  const days = useMemo(() => {
    if (inThread) return [];
    const clock = { now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    let previous: string | null | undefined;
    const compactDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    return items.map((item) => {
      const timestamp = item.kind === 'message' ? item.message.timestamp : item.send.dispatchedAt;
      const day = dayOf({ timestamp, allDay: false }, clock.timeZone);
      const label =
        day === previous
          ? null
          : request.conversation.source === 'imessage'
            ? dayLabel(day, clock)
            : compactDate.format(timestamp);
      previous = day;
      return label;
    });
  }, [items, inThread]);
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
      {window.history && !items.length && (
        <p className="chat-empty">No imported messages in this conversation window.</p>
      )}
      {window.history && inThread && (!window.history.parentImported || window.history.incompleteContext) && (
        <div className="chat-missing-context">
          <p>
            {!window.history.parentImported ? 'The parent message is outside the imported history. ' : ''}
            {window.history.incompleteContext
              ? 'Some replies or ancestors are not imported. Only held messages are shown.'
              : ''}
          </p>
          <ConversationImportGap
            source={request.conversation.source}
            missing={!window.history.parentImported ? 'Original message' : 'Some replies or ancestors'}
          />
        </div>
      )}
      {items.length > 0 && (
        <Virtuoso
          ref={virtuoso}
          className="chat-history__list"
          style={
            inThread && !contextOnly
              ? { height: threadListHeight === null ? 'min(60vh, 600px)' : threadListHeight }
              : undefined
          }
          data={items}
          firstItemIndex={firstIndex}
          initialTopMostItemIndex={openingPosition}
          computeItemKey={(_, item) => itemKey(item)}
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
          itemContent={(_, item) => {
            const position = items.indexOf(item);
            const day = days[position] && (
              <div className="reader-chat-day chat-history__day">
                <span>{days[position]}</span>
              </div>
            );
            if (item.kind === 'send')
              return (
                <>
                  {day}
                  <PendingSendView send={item.send} sendState={renderSendState?.(item.send)} />
                </>
              );
            const { message, index, album } = item;
            // An imported Sent part shows no state of its own; only its batch's remaining work stays under it.
            const attached = placed.attached.get(message.id);
            return (
              <>
                {day}
                {message.id === firstSlackReply && (
                  <div className="chat-thread-pane__reply-count">
                    {replyTotal} {replyTotal === 1 ? 'reply' : 'replies'}
                  </div>
                )}
                <ChatMessageView
                  message={message}
                  runPosition={
                    album
                      ? spanRunPosition(messages, index, album.last, request.aroundId)
                      : messageRunPosition(messages, index, request.aroundId)
                  }
                  album={album ? { members: album.members, hdCopies: album.hdCopies } : undefined}
                  current={
                    !contextOnly &&
                    ((request.aroundId !== undefined && itemRecords(item).includes(request.aroundId)) ||
                      message.nativeId === selectedParentId)
                  }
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
                  sendState={attached && attached.remaining !== 'none' ? renderSendState?.(attached) : undefined}
                />
              </>
            );
          }}
        />
      )}
    </div>
  );
}
