import { InboxReplyLayout } from './InboxReplyLayout';
import { useInboxLayoutAnchor } from '../../lib/inboxReaderAnchor';
import { Button, InlineAction } from '../ui/button';
import {
  useConversationReaderProps,
  type ConversationReaderProps,
  type InboxReaderProps,
} from './conversationReaderPort';
export type { InboxReaderProps } from './conversationReaderPort';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle, type ListRange } from 'react-virtuoso';
import { INBOX_PAGE_SIZE, type InboxChatHistory } from '../../../../shared/web/inboxConversations';
import type { ChatMessage } from '../../../../shared/web/chat';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { useInboxWindow, type InboxWindowQuery } from '../../lib/useInboxWindow';
import { USER_SCROLL_EVENTS, isUserScrollIntent, observeLayout, useTargetPin } from '../../lib/useTargetPin';
import { ChatMessageView } from '../chat/ChatMessageView';
import { DmHeading } from '../chat/DmHeading';
import { SlackThreadPane } from '../chat/SlackThreadPane';
import { SlackThreadSummary } from '../chat/SlackThreadSummary';
import { ConversationImportGap } from '../content-detail/ImportIssueView';
import { albumLayout, albumRecordIds, albumRowKey, messageRunPosition, spanRunPosition } from '../chat/messageRuns';
import { useRowFirstIndex } from '../../lib/useRowFirstIndex';
import { useNavigationVisitState } from '../../lib/navigationHistoryContext';
import type { SourceConversation } from '../../../../shared/web/chat';
import './InboxChatReader.css';
export const chatInspection = (message: ChatMessage): InspectionItem => ({
  id: message.id,
  source: message.conversation.source,
  accountId: message.conversation.accountId,
  title: null,
  preview: message.preview,
  timestamp: message.timestamp,
  context: message.context,
  unread: message.unread,
  who: message.who,
  direction: message.direction,
});
/** Room above a freshly opened chat message: half its tallest floating toolbar (46 px, outgoing iMessage) plus 1 px. */
export const OPENED_MESSAGE_TOP_GAP = 24;
/** Where the Inbox toolbar floats (message-actions.css); compact and coarse-pointer layouts keep it in the flow. */
const FLOATING_TOOLBAR_QUERY = '(hover: hover) and (pointer: fine) and (min-width: 701px)';
/** One stable empty window, so the album rows of no page are computed once. */
const NO_MESSAGES: ChatMessage[] = [];
const merge = (old: InboxChatHistory, next: InboxChatHistory): InboxChatHistory => ({
  ...next,
  replies: { ...old.replies, ...next.replies },
});
/** Inbox deliberately owns visibility and read policy; Chat's ordinary all-visible read behavior remains in ChatHistoryList. */
export function InboxChatReader(props: InboxReaderProps | ConversationReaderProps): JSX.Element {
  const reader = useConversationReaderProps(props);
  return (
    <ChatReaderHost
      key={JSON.stringify([reader.sessionKey, reader.selection])}
      reader={reader}
      inlineActions={'request' in props}
    />
  );
}
type OpenThread = { parentId: string; recordId: string };
function ChatReaderHost({
  reader,
  inlineActions,
}: {
  reader: ConversationReaderProps;
  inlineActions: boolean;
}): JSX.Element {
  // The Thread belongs to the visit, as the reading window does (app-navigation-history, "History restores view
  // context"): Back reopens it. A saved null means the user returned to the channel.
  const [savedThread, saveThread] = useNavigationVisitState<OpenThread | null>(
      `inbox-thread:${JSON.stringify([reader.sessionKey, reader.selection])}`,
    ),
    [thread, setOpenThread] = useState<OpenThread | null>(savedThread ?? null),
    [opened, setOpened] = useState<SourceConversation | null>(null);
  const setThread = (next: OpenThread | null): void => {
    setOpenThread(next);
    saveThread(next);
  };
  // A Thread that Back restored saw no opener take focus. Its surviving trigger is the summary of its original in the
  // channel (inbox-conversations), or the channel itself when that summary is outside the rendered window.
  const restoredThread = useRef(thread),
    hostNode = useRef<HTMLDivElement>(null);
  const channelControl = (parentId: string) => (): HTMLElement | null => {
    const channel = hostNode.current?.querySelector<HTMLElement>(':scope > .inbox-chat-history') ?? null,
      replies = [...(channel?.querySelectorAll<HTMLElement>('[data-thread-parent]') ?? [])].find(
        (node) => node.dataset.threadParent === parentId,
      );
    return replies?.querySelector<HTMLElement>('.inbox-reply-toggle') ?? channel;
  };
  const layout = useContext(InboxReplyLayout);
  const transition = (parent: string | null, after: () => void, focus: boolean): void => {
    const switchComposer = layout?.switchComposer.current;
    if (switchComposer) switchComposer(parent, after, focus);
    else after();
  };
  // A reply summary leaves focus on the Thread's Back control; a message Reply focuses the thread field. Reply on a
  // message of the open Thread keeps that Thread, so its loaded window and reading position stay.
  const openThread = (parentId: string, recordId: string, focus = false): void => {
    transition(
      parentId,
      () => {
        setThread(thread?.parentId === parentId ? thread : { parentId, recordId });
        if (opened) reader.onConversation?.({ conversation: opened, threadParent: parentId });
      },
      focus,
    );
  };
  useEffect(() => {
    if (!layout) return;
    layout.openThread.current = openThread;
    return () => {
      layout.openThread.current = null;
    };
  });
  // Back returns focus to the control that opened the Thread (SlackThreadPane), not to the channel field.
  const closeThread = (): void => {
    transition(
      null,
      () => {
        setThread(null);
        if (opened) reader.onConversation?.({ conversation: opened, threadParent: null });
      },
      false,
    );
  };
  return (
    <div ref={hostNode} className={`inbox-chat-reader-host${thread ? ' inbox-chat-reader-host--thread' : ''}`}>
      <ChatWindow
        {...reader}
        inlineActions={inlineActions}
        onConversation={(value) => {
          setOpened(value.conversation);
          reader.onConversation?.({
            ...value,
            threadParent: thread ? thread.parentId : savedThread === null ? null : value.threadParent,
          });
        }}
        onOpenThread={openThread}
      />
      {thread && opened && (
        <SlackThreadPane
          key={`${thread.parentId}:${thread.recordId}`}
          conversation={opened}
          parentId={thread.parentId}
          focusedRecordId={thread.recordId}
          inboxBack={!!layout}
          conversationLabel={opened.label}
          onClose={closeThread}
          returnFocusTo={thread === restoredThread.current ? channelControl(thread.parentId) : undefined}
          history={
            <ChatWindow
              {...reader}
              selection={{ ...reader.selection, recordId: thread.recordId }}
              inlineActions={inlineActions}
              parentId={thread.parentId}
            />
          }
          composer={null}
        />
      )}
    </div>
  );
}
function ChatWindow({
  selection: request,
  port,
  contextLabel,
  discloseReplies,
  inlineActions,
  onRecord,
  onDisplayed,
  onReadChoice,
  parentId,
  sessionKey,
  onHeading,
  onPlaced,
  stopRef,
  onConversation,
  onOpenThread,
}: ConversationReaderProps & {
  inlineActions: boolean;
  parentId?: string;
  onPlaced?: () => void;
  onOpenThread?: (parentId: string, recordId: string) => void;
}): JSX.Element {
  const key = JSON.stringify(['inbox-chat', sessionKey, request, parentId]),
    read = useCallback(
      async (query: InboxWindowQuery, lane: 'foreground' | 'background' = 'foreground') => {
        const meta = await port.readChat(
          {
            ...query,
            ...(parentId ? { parentId } : {}),
            limit: INBOX_PAGE_SIZE,
          },
          lane,
        );
        return {
          items: meta.history.messages,
          olderCursor: meta.history.olderCursor,
          newerCursor: meta.history.newerCursor,
          total: meta.history.total,
          meta,
        };
      },
      [key, port],
    );
  const windowState = useInboxWindow<ChatMessage, InboxChatHistory>(
      key,
      read,
      request.conversation!.accountId,
      merge,
      JSON.stringify(['inbox-chat', sessionKey, request]),
    ),
    page = windowState.page,
    messages = page?.items ?? NO_MESSAGES,
    list = useRef<VirtuosoHandle>(null),
    root = useRef<HTMLDivElement>(null),
    scroller = useRef<HTMLElement | null>(null),
    [scrollerNode, setScrollerNode] = useState<HTMLElement | null>(null),
    ownPinStop = useRef<(() => void) | null>(null),
    pinStop = stopRef ?? ownPinStop,
    initial = useRef(false),
    targetScrolled = useRef(false),
    initialDiscussion = useRef(false),
    initialLocation = useRef<{ index: number; align: 'start'; offset: number } | null>(null),
    restoreAnchor = useRef<{ id: string; offset: number } | null>(null),
    restoring = useRef(false),
    activatedControl = useRef(false),
    remember = useRef(windowState.remember),
    [shown, setShown] = useState<string[]>([]),
    [mount, setMount] = useState(0),
    [discussionHeight, setDiscussionHeight] = useState(360),
    [targetVisible, setTargetVisible] = useState(false);
  // A WhatsApp album draws its loaded members in 1 row (messaging-polish D3): Virtuoso shows rows, not messages.
  const albums = useMemo(() => albumLayout(messages), [messages]),
    rows = useMemo(() => messages.filter((m) => !albums.hidden.has(m.id)), [messages, albums]);
  const rowKey = (m: ChatMessage): string => {
      const album = albums.rows.get(m.id);
      return album ? albumRowKey(album) : m.id;
    },
    rowRecords = (m: ChatMessage): string[] => {
      const album = albums.rows.get(m.id);
      return album ? albumRecordIds(album) : [m.id];
    },
    /** The row of a record: an album member or its HD copy is in its album's row. */
    rowOf = (id: string | null | undefined): string | null => (id ? (albums.leadOf.get(id) ?? id) : null),
    rowIndex = (id: string | null | undefined): number => {
      const row = rowOf(id);
      return row === null ? -1 : rows.findIndex((m) => m.id === row);
    },
    firstIndex = useRowFirstIndex(rows, rowKey, windowState.firstIndex);
  const discussion = page?.meta.discussion,
    selected = messages.find((m) => m.id === request.recordId),
    targetCallbacks = useRef({ onRecord, onDisplayed, onHeading, onConversation });
  targetCallbacks.current = { onRecord, onDisplayed, onHeading, onConversation };
  remember.current = windowState.remember;
  useEffect(() => {
    if (selected) targetCallbacks.current.onRecord(chatInspection(selected));
    if (!parentId && page) {
      const conversation = page.meta.history.conversation;
      targetCallbacks.current.onHeading?.({
        recordId: request.recordId,
        title: (conversation.kind === 'channel' && !conversation.label.startsWith('#') ? '#' : '') + conversation.label,
        headingParticipants: conversation.headingParticipants,
        headingTail: conversation.headingTail,
        source: conversation.source,
        accountLabel: null,
        conversationKind: conversation.kind,
        timestamp: selected?.timestamp ?? null,
      });
    }
  }, [selected, page?.meta.history.conversation.label, parentId, request.recordId]);
  // The reader's reply box writes to this conversation; a reply target names its thread (improve-inbox-reply-composers D4).
  const opened = !parentId && page ? page.meta.history.conversation : null,
    threadParent = !parentId && discussion && discussion.originalId !== request.recordId ? discussion.parentId : null;
  // Only the facts the box uses: new arrivals (newest, count, unread, other coverage) do not re-render the reader.
  const openedFacts = opened
    ? JSON.stringify([
        opened.source,
        opened.accountId,
        opened.nativeConversationId,
        opened.unavailable,
        opened.enabled,
        opened.label,
        opened.imessageService ?? null,
        opened.coverage?.phase ?? null,
        opened.coverage?.slack?.sessionLost ?? null,
      ])
    : null;
  useEffect(() => {
    if (opened) targetCallbacks.current.onConversation?.({ conversation: opened, threadParent });
  }, [openedFacts, threadParent]);
  // The floating toolbar of a main-history message rises half its height above the row
  // (float-inbox-message-toolbar). A fresh opening keeps that much room above the opened message, so its toolbar is
  // whole; a discussion pane scrolls its own way.
  const floats = typeof matchMedia !== 'function' || matchMedia(FLOATING_TOOLBAR_QUERY).matches;
  const topGap = inlineActions && !parentId && floats ? OPENED_MESSAGE_TOP_GAP : 0;
  // Keep the mount target stable while Virtuoso measures preceding variable-height messages.
  // rangeChanged can run before the initial scroll finishes; it must not replace this target.
  if (page && !initialLocation.current) {
    const saved = windowState.anchor();
    restoreAnchor.current = windowState.restored && saved.id ? { id: saved.id, offset: saved.offset } : null;
    restoring.current = !!restoreAnchor.current;
    let index = rowIndex(saved.id ?? (parentId ? request.recordId : page.meta.anchorId));
    if (index < 0) index = rowIndex(parentId ? request.recordId : page.meta.anchorId);
    initialLocation.current = {
      index: Math.max(0, index),
      align: 'start',
      // A saved reading position keeps its offset. A fresh opening leaves room for the floating toolbar.
      offset: saved.offset !== 0 ? -saved.offset : restoreAnchor.current ? 0 : -topGap,
    };
  }
  // A fresh opening keeps its anchor in view while media and neighbours settle (improve-inbox-reply-composers D3).
  // A discussion keeps its own scrollIntoView below and only takes the highlight.
  const pinId = parentId ? request.recordId : (page?.meta.anchorId ?? null),
    pinIndex = rowIndex(pinId),
    { highlighted } = useTargetPin({
      list,
      scroller: parentId ? null : scrollerNode,
      index: pinIndex,
      targetId: pinIndex >= 0 ? pinId : null,
      restored: windowState.restored,
      stopRef: pinStop,
      topGap,
    }),
    flash = highlighted !== null && highlighted === request.recordId;
  useEffect(() => {
    if (!page || initialDiscussion.current) return;
    initialDiscussion.current = true;
    if (
      !windowState.restored &&
      !parentId &&
      (request.conversation?.source === 'slack' || request.conversation?.source === 'teams') &&
      discussion &&
      discussion.originalId !== request.recordId
    ) {
      onOpenThread?.(discussion.parentId, request.recordId);
      return;
    }
    if (!windowState.restored && !parentId && discussion?.originalId && discussion.originalId !== request.recordId)
      windowState.expand(discussion.originalId);
    // A thread opened from Inbox Threads shows its original with its replies disclosed.
    else if (
      !windowState.restored &&
      !parentId &&
      discloseReplies &&
      (page.meta.replies[request.recordId]?.held ?? 0) > 0
    )
      windowState.expand(request.recordId);
  }, [page, mount]);
  useInboxLayoutAnchor(
    scrollerNode,
    'data-inbox-message',
    windowState.remember,
    pinStop,
    () => {
      restoring.current = false;
      restoreAnchor.current = null;
    },
    (id, offset) => {
      const index = rowIndex(id);
      if (index >= 0) list.current?.scrollToIndex({ index, align: 'start', offset: -offset, behavior: 'auto' });
    },
  );
  const rememberVisible = useCallback(() => {
    const viewport = scroller.current;
    if (restoring.current || activatedControl.current || !initial.current || !viewport) return;
    const view = viewport.getBoundingClientRect();
    // Virtuoso's range includes overscan. A tall row's expanded discussion can
    // still intersect the viewport after its own message has scrolled above it.
    const wrapper = [...(root.current?.querySelectorAll<HTMLElement>('[data-inbox-message]') ?? [])].find((node) => {
      if (node.closest('.inbox-history-list') !== viewport) return false;
      const bounds = node.getBoundingClientRect();
      return bounds.bottom > view.top && bounds.top < view.bottom;
    });
    const id = wrapper?.dataset.inboxMessage;
    const element = wrapper?.querySelector<HTMLElement>('[data-chat-record]');
    if (!id || element?.dataset.chatRecord !== id) return;
    // A nested reply can scroll while its own list is visible but an outer
    // Virtuoso list is still hidden for measurement. Keep the saved return
    // position until every containing list has settled.
    for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement)
      if (ancestor.dataset.testid === 'virtuoso-item-list' && getComputedStyle(ancestor).visibility === 'hidden')
        return;
    const offset = element.getBoundingClientRect().top - view.top;
    remember.current(id, offset);
  }, []);
  useEffect(() => {
    const viewport = scroller.current;
    if (!page || !viewport) return;
    const onIntent = (event: Event) => {
      const target = event.target;
      const control =
        target instanceof Element && target.closest('button, a, input, select, textarea, [role="button"]');
      const activates =
        !!control &&
        (event.type === 'pointerdown' ||
          event.type === 'touchstart' ||
          (event instanceof KeyboardEvent && (event.key === 'Enter' || event.key === ' ')));
      if (activates) {
        // A later control may be used after an earlier disclosure changed the layout.
        // Capture that new position, then ignore focus/measurement scrolls from this action.
        activatedControl.current = false;
        rememberVisible();
      }
      activatedControl.current = activates;
    };
    viewport.addEventListener('scroll', rememberVisible, { passive: true });
    for (const type of ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'])
      viewport.addEventListener(type, onIntent, { passive: true });
    return () => {
      viewport.removeEventListener('scroll', rememberVisible);
      for (const type of ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'])
        viewport.removeEventListener(type, onIntent);
    };
  }, [page, rememberVisible]);
  useEffect(() => {
    const target = restoreAnchor.current,
      viewport = scroller.current,
      container = root.current;
    if (!page || !target || !viewport || !container) return;
    let frame = 0;
    const align = () => {
      if (!restoring.current) return;
      const element = [...container.querySelectorAll<HTMLElement>('[data-chat-record]')].find(
        (node) => node.dataset.chatRecord === target.id,
      );
      if (!element) return;
      for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement)
        if (ancestor.dataset.testid === 'virtuoso-item-list' && getComputedStyle(ancestor).visibility === 'hidden')
          return;
      const delta = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top - target.offset;
      if (Math.abs(delta) > 1) viewport.scrollTop += delta;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(align);
    };
    // The same user input that stops the target pin (useTargetPin) ends the restore.
    const stop = (event: Event) => {
      if (!isUserScrollIntent(event)) return;
      restoring.current = false;
      restoreAnchor.current = null;
    };
    const unobserve = observeLayout(container, schedule);
    for (const type of USER_SCROLL_EVENTS) viewport.addEventListener(type, stop, { passive: true });
    schedule();
    return () => {
      unobserve();
      cancelAnimationFrame(frame);
      for (const type of USER_SCROLL_EVENTS) viewport.removeEventListener(type, stop);
    };
  }, [page]);
  const range = useCallback(
    (range: ListRange) => {
      const visible = rows
        .slice(Math.max(0, range.startIndex - firstIndex), range.endIndex - firstIndex + 1)
        .flatMap(rowRecords);
      setShown((old) => (old.join('|') === visible.join('|') ? old : visible));
      if (
        !initial.current &&
        initialLocation.current &&
        range.startIndex - firstIndex <= initialLocation.current.index &&
        range.endIndex - firstIndex >= initialLocation.current.index
      )
        initial.current = true;
      if (initial.current) rememberVisible();
    },
    [rows, albums, firstIndex, rememberVisible],
  );
  // A nested reply's viewport may itself be clipped by the main history viewport.
  // IntersectionObserver includes every clipping ancestor before read/media activation.
  // Virtuoso hides measuring items during its initial scroll. Activating their media
  // then changes the measured heights and can keep that initial scroll pending forever.
  useEffect(() => {
    if (!selected || !shown.includes(selected.id)) {
      setTargetVisible(false);
      return;
    }
    const node = [...(root.current?.querySelectorAll<HTMLElement>('[data-chat-record]') ?? [])].find(
      (element) => element.dataset.chatRecord === rowOf(selected.id),
    );
    if (!node) return;
    const itemLists: HTMLElement[] = [];
    for (let ancestor: HTMLElement | null = node.parentElement; ancestor; ancestor = ancestor.parentElement)
      if (ancestor.dataset.testid === 'virtuoso-item-list') itemLists.push(ancestor);
    let intersects = false;
    const update = () => {
      const positioned = itemLists.every((element) => getComputedStyle(element).visibility !== 'hidden');
      if (positioned && parentId && !windowState.restored && !targetScrolled.current) {
        targetScrolled.current = true;
        node.parentElement
          ?.querySelector<HTMLElement>('.inbox-attention-marker')
          ?.scrollIntoView?.({ block: 'center' });
        // The reply now sits in view inside its discussion; the outer list stops pinning its original.
        onPlaced?.();
      }
      setTargetVisible(intersects && positioned);
    };
    const observer = new IntersectionObserver((entries) => {
        intersects = entries.some((entry) => entry.isIntersecting);
        update();
      }),
      visibility = new MutationObserver(update);
    for (const itemList of itemLists) visibility.observe(itemList, { attributes: true, attributeFilter: ['style'] });
    observer.observe(node);
    return () => {
      observer.disconnect();
      visibility.disconnect();
    };
  }, [selected?.id, shown]);
  // A displayed target counts at once (speed-inbox-and-unread D5); the visibility gate above keeps offscreen ones out.
  useEffect(() => {
    if (selected && targetVisible) targetCallbacks.current.onDisplayed(selected.id);
  }, [selected, targetVisible]);
  return (
    <div
      ref={root}
      className={parentId ? 'inbox-discussion' : 'inbox-chat-history'}
      tabIndex={-1}
      data-message-action-scope
      data-testid={parentId ? 'inbox-thread-history' : 'inbox-chat-history'}
    >
      {!parentId && page && !onHeading && (
        <h2 className="inbox-conversation-title">
          {page.meta.history.conversation.kind === 'channel' && !page.meta.history.conversation.label.startsWith('#')
            ? '#'
            : ''}
          <DmHeading
            title={page.meta.history.conversation.label}
            participants={page.meta.history.conversation.headingParticipants}
            tail={page.meta.history.conversation.headingTail}
          />
        </h2>
      )}
      {windowState.loading && <p role="status">Loading held messages…</p>}
      {windowState.error && (
        <p role="alert">
          {windowState.error}{' '}
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              void windowState.refresh().then(() => {
                initial.current = false;
                initialLocation.current = null;
                initialDiscussion.current = false;
                targetScrolled.current = false;
                setMount((value) => value + 1);
              });
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {windowState.changed && (
        <p role="status">
          Conversation changed.{' '}
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              void windowState.refresh().then(() => {
                initial.current = false;
                initialLocation.current = null;
                initialDiscussion.current = false;
                targetScrolled.current = false;
                setMount((value) => value + 1);
              });
            }}
          >
            Refresh around selected message
          </Button>
        </p>
      )}
      {page &&
        (page.meta.history.conversation.coverage?.phase === 'importing' ||
          (parentId && (!page.meta.history.parentImported || page.meta.history.incompleteContext))) && (
          <p className="inbox-context-coverage">
            {page.meta.history.conversation.coverage?.phase === 'importing' ? 'Import incomplete. ' : ''}
            {parentId && (!page.meta.history.parentImported || page.meta.history.incompleteContext)
              ? ' Some original messages or ancestors are not held.'
              : ''}
          </p>
        )}
      {!parentId &&
        request.conversation?.source !== 'slack' &&
        request.conversation?.source !== 'teams' &&
        discussion &&
        !discussion.originalId && (
          <section className="inbox-orphan">
            <p>The original message is outside the imported history. Held replies:</p>
            <ConversationImportGap source={request.conversation.source} missing="Original message" />
            <ChatWindow
              {...{ sessionKey, selection: request, port, contextLabel, onRecord, onDisplayed, onReadChoice }}
              inlineActions={inlineActions}
              parentId={discussion.parentId}
              onPlaced={() => pinStop.current?.()}
            />
          </section>
        )}
      {parentId && page?.meta.original && (
        <div className="inbox-thread-original">
          <ChatMessageView
            message={page.meta.original}
            inThread
            inboxContext
            onReadChoice={onReadChoice}
            onReactionsChanged={windowState.revalidate}
          />
          <span className="inbox-thread-count">
            {page.total} {page.total === 1 ? 'reply' : 'replies'}
          </span>
        </div>
      )}
      {page && messages.length === 0 && <p>No held messages in this window.</p>}
      {!!messages.length && (
        <Virtuoso
          key={mount}
          ref={list}
          scrollerRef={(node) => {
            scroller.current = node instanceof HTMLElement ? node : null;
            setScrollerNode(scroller.current);
          }}
          className="inbox-history-list"
          style={{ height: parentId ? Math.min(360, Math.max(1, discussionHeight)) : 'min(65vh, 650px)' }}
          {...(parentId ? { totalListHeightChanged: setDiscussionHeight } : {})}
          data={rows}
          firstItemIndex={firstIndex}
          initialTopMostItemIndex={initialLocation.current ?? 0}
          computeItemKey={(_, m) => rowKey(m)}
          followOutput={false}
          rangeChanged={range}
          components={{
            Header: () =>
              page?.olderCursor ? (
                <div className="inbox-history-boundary">
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={windowState.busy}
                    onClick={() => void windowState.load('older')}
                  >
                    Load earlier
                  </Button>
                </div>
              ) : null,
            Footer: () =>
              page?.newerCursor ? (
                <div className="inbox-history-boundary">
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={windowState.busy}
                    onClick={() => void windowState.load('newer')}
                  >
                    Load later
                  </Button>
                </div>
              ) : parentId ? null : (
                <div className="inbox-history-boundary">
                  <span>End of held history</span>
                </div>
              ),
          }}
          itemContent={(_, message) => {
            const count = page?.meta.replies[message.id],
              expanded = windowState.expanded.includes(message.id),
              album = albums.rows.get(message.id),
              index = messages.indexOf(message),
              // The selected record, or an album member or HD copy that this row draws.
              target = rowRecords(message).includes(request.recordId);
            return (
              <div
                className={`inbox-chat-record${flash && target ? ' reader-target--flash' : ''}`}
                data-inbox-message={message.id}
              >
                {target && (
                  <p className="inbox-attention-marker" role="status" data-testid="inbox-attention-marker">
                    Selected {contextLabel ?? 'cited'} message
                  </p>
                )}
                <ChatMessageView
                  message={message}
                  dayStart={
                    !parentId &&
                    (index === 0 ||
                      new Date(messages[index - 1]!.timestamp).toDateString() !==
                        new Date(message.timestamp).toDateString())
                  }
                  runPosition={
                    album
                      ? spanRunPosition(messages, index, album.last, request.recordId)
                      : messageRunPosition(messages, index, request.recordId)
                  }
                  album={album ? { members: album.members, hdCopies: album.hdCopies } : undefined}
                  current={target}
                  inThread={!!parentId}
                  // A Slack window with a parent is the Inbox Thread, which has the thread field.
                  threadField={!!parentId}
                  displayed={target ? targetVisible : shown.includes(message.id)}
                  inboxContext
                  actionLayout={inlineActions ? 'inbox' : 'overlay'}
                  onReadChoice={onReadChoice}
                  onReactionsChanged={windowState.revalidate}
                />
                {!parentId && count && (count.held > 0 || (count.reported ?? 0) > 0) && (
                  <div className="inbox-replies" data-thread-parent={message.nativeId}>
                    {request.conversation?.source === 'slack' ? (
                      <SlackThreadSummary
                        summary={message.slackThread}
                        count={count.held}
                        incomplete={count.incomplete}
                        className="inbox-reply-toggle"
                        onOpen={() => onOpenThread?.(message.nativeId, message.id)}
                      />
                    ) : (
                      <InlineAction
                        tone="link"
                        size="small"
                        className="inbox-reply-toggle"
                        aria-expanded={expanded}
                        aria-controls={`replies-${encodeURIComponent(message.id)}`}
                        onClick={() => windowState.toggle(message.id)}
                      >
                        {request.conversation?.source === 'imessage' ? (
                          <>
                            <span aria-hidden="true">{expanded ? '⌃' : '⌄'}</span> {expanded ? 'Hide' : 'Show'}{' '}
                            {count.held.toLocaleString()} {count.held === 1 ? 'reply' : 'replies'}
                          </>
                        ) : (
                          <>
                            {expanded ? '▾' : '▸'} {count.held.toLocaleString()} held{' '}
                            {count.held === 1 ? 'reply' : 'replies'}
                          </>
                        )}
                        {count.incomplete ? ' · Partial history' : ''}
                      </InlineAction>
                    )}
                    {request.conversation?.source !== 'slack' && expanded && (
                      <div id={`replies-${encodeURIComponent(message.id)}`}>
                        <ChatWindow
                          {...{
                            sessionKey,
                            selection: request,
                            port,
                            contextLabel,
                            inlineActions,
                            onRecord,
                            onDisplayed,
                            onReadChoice,
                          }}
                          parentId={message.nativeId}
                          onPlaced={() => pinStop.current?.()}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          }}
        />
      )}
    </div>
  );
}
