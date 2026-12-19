import { ContactOrigin } from '../NavigationLink';
import { createPortal } from 'react-dom';
import {
  ReaderMailActionsContext,
  ReaderMailHistoryContext,
  ReaderSourceLinkOwnerContext,
  ReaderStarShortcutContext,
} from './readerMailHeader';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/button';
import {
  useConversationReaderProps,
  type ConversationReaderPort,
  type ConversationReaderProps,
  type InboxReaderProps,
  type ReaderHeading,
} from './conversationReaderPort';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle, type ListRange } from 'react-virtuoso';
import { INBOX_PAGE_SIZE } from '../../../../shared/web/inboxConversations';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { useInboxWindow, type InboxWindowQuery } from '../../lib/useInboxWindow';
import { rememberInboxScrollAnchor, useInboxLayoutAnchor } from '../../lib/inboxReaderAnchor';
import { useTargetPin } from '../../lib/useTargetPin';
import { useInspectedContent } from '../../lib/useInspectedContent';
import { InspectedContentReader } from '../content-detail/InspectedContentReader';
import { formatRecordDate } from '../../lib/listDate';
import { MailMessageActions, isMailActionSource } from '../content-detail/MailMessageActions';
import { useMailComposeUnavailable } from '../content-detail/MailComposeActions';
import { openAnswer } from '../../lib/composeSessions';
import { ReaderReplyContext } from './readerReplyContext';
import { MailEnvelopeInHeaderContext } from '../content-detail/MailDetail';

export function InboxEmailThreadReader(props: InboxReaderProps | ConversationReaderProps): JSX.Element {
  const reader = useConversationReaderProps(props);
  return (
    <ContactOrigin.Provider value={reader.selection.conversation ?? null}>
      <EmailWindow key={JSON.stringify([reader.sessionKey, reader.selection])} {...reader} />
    </ContactOrigin.Provider>
  );
}
function EmailWindow({
  sessionKey,
  selection: request,
  port,
  contextLabel,
  onRecord,
  onDisplayed,
  onHeading,
  onReadChoice,
  stopRef,
  onThread,
}: ConversationReaderProps): JSX.Element {
  const key = JSON.stringify(['inbox-mail', sessionKey, request]),
    read = useCallback(
      async (query: InboxWindowQuery, lane: 'foreground' | 'background' = 'foreground') => {
        const page = await port.readEmail({ ...query, limit: INBOX_PAGE_SIZE }, lane);
        return {
          items: page.rows,
          olderCursor: page.olderCursor,
          newerCursor: page.newerCursor,
          total: page.total,
          meta: null,
        };
      },
      [key, port],
    );
  const ownPinStop = useRef<(() => void) | null>(null);
  const pinStop = stopRef ?? ownPinStop;
  const mailSource = request.conversation!.source;
  const composeUnavailable = useMailComposeUnavailable(mailSource, request.conversation!.accountId);
  const state = useInboxWindow<InspectionItem, null>(key, read, request.conversation!.accountId),
    rows = state.page?.items ?? [],
    list = useRef<VirtuosoHandle>(null),
    scroller = useRef<HTMLElement | null>(null),
    [scrollerNode, setScrollerNode] = useState<HTMLElement | null>(null),
    initial = useRef(false),
    initialExpansion = useRef(false),
    initialLocation = useRef<{ index: number; align: 'start'; offset: number } | null>(null),
    [mount, setMount] = useState(0),
    callbacks = useRef({ onRecord, onDisplayed, onThread });
  callbacks.current = { onRecord, onDisplayed, onThread };
  // In the shared reader, the toolbar Reply targets the reply box (improve-inbox-reply-composers D2, D4).
  const replyBox = useContext(ReaderReplyContext);
  // Virtuoso hides its item list until the list reaches its first location. The Inbox reply box sits in that list,
  // and a hidden element takes no focus, so the toolbar Reply's focus waits until the list shows.
  const [listShown, setListShown] = useState(false),
    listShownRef = useRef(listShown),
    focusWhenShown = useRef(false);
  listShownRef.current = listShown;
  useEffect(() => {
    if (!scrollerNode) return;
    const lists = [scrollerNode, ...scrollerNode.querySelectorAll<HTMLElement>('[data-testid="virtuoso-item-list"]')];
    const update = () => setListShown(lists.every((element) => getComputedStyle(element).visibility !== 'hidden'));
    const visibility = new MutationObserver(update);
    for (const element of lists) visibility.observe(element, { attributes: true, attributeFilter: ['style'] });
    update();
    return () => visibility.disconnect();
  }, [scrollerNode]);
  useEffect(() => {
    if (!listShown || !focusWhenShown.current) return;
    focusWhenShown.current = false;
    replyBox?.focus();
  }, [listShown]);
  useEffect(() => {
    if (state.page)
      callbacks.current.onThread?.({
        accountId: request.conversation!.accountId,
        rows: state.page.items,
        inspect: port.inspect,
      });
  }, [state.page, port]);
  const selectedIndex = rows.findIndex((row) => row.id === request.recordId);
  const selected = rows[selectedIndex];
  const headerActions = useContext(ReaderMailActionsContext);
  const starShortcut = useContext(ReaderStarShortcutContext);
  const headerHistory = useContext(ReaderMailHistoryContext);
  const compact = !!headerActions && !!headerHistory && !!onHeading;
  const [historyChoice, setHistoryChoice] = useState<boolean | null>(null);
  const showHistory =
    historyChoice ??
    (state.restored &&
      (state.anchor().id !== request.recordId || state.expanded.some((id) => id !== request.recordId)));
  const visibleRows = compact && !showHistory && selected ? [selected] : rows;
  const firstIndex = state.firstIndex + (compact && !showHistory && selected ? selectedIndex : 0);
  const otherCount = rows.length - (selected ? 1 : 0);
  const historyKind = selectedIndex === rows.length - 1 ? 'earlier' : selectedIndex === 0 ? 'later' : 'other';
  const historyLabel = `${otherCount} ${historyKind} message${otherCount === 1 ? '' : 's'}`;
  const toggleHistory = () => {
    pinStop.current?.();
    setHistoryChoice(!showHistory);
    requestAnimationFrame(() => {
      list.current?.scrollToIndex({ index: 0, align: 'start', behavior: 'auto' });
      headerHistory?.querySelector<HTMLButtonElement>('[data-mail-history-toggle]')?.focus({ preventScroll: true });
    });
  };
  // `header`: the selected message's actions in the frame's sender line, whose star takes S in the Inbox reader.
  const messageActions = (row: InspectionItem, header = false) =>
    isMailActionSource(mailSource) ? (
      <MailMessageActions
        timestamp={row.timestamp}
        localDelete={{ title: row.title }}
        recordId={row.id}
        source={mailSource}
        shortcut={header && starShortcut}
        onReadChoice={onReadChoice}
        onReply={
          composeUnavailable
            ? undefined
            : replyBox
              ? () => {
                  replyBox.setMailTarget(row.id, 'reply');
                  if (listShownRef.current) replyBox.focus();
                  else focusWhenShown.current = true;
                }
              : (from) => {
                  state.expand(row.id);
                  openAnswer(row.id, 'reply', from);
                }
        }
      />
    ) : null;
  const [mailHeading, setMailHeading] = useState<{ recordId: string; mail: ReaderHeading['mail'] } | null>(null);
  useEffect(() => {
    if (selected) {
      callbacks.current.onRecord(selected);
      onHeading?.({
        recordId: selected.id,
        title: selected.title ?? '(No subject)',
        source: selected.source,
        accountLabel: null,
        timestamp: selected.timestamp,
        mail: mailHeading?.recordId === selected.id ? mailHeading.mail : undefined,
      });
    }
  }, [selected, mailHeading]);
  if (state.page && !initialLocation.current) {
    const saved = state.anchor();
    let index = visibleRows.findIndex((row) => row.id === (saved.id ?? request.recordId));
    if (index < 0) index = visibleRows.findIndex((row) => row.id === request.recordId);
    initialLocation.current = {
      index: Math.max(0, index),
      align: 'start',
      offset: saved.offset === 0 ? 0 : -saved.offset,
    };
  }
  // The target expands after mount and its body loads later; keep it in view meanwhile (improve-inbox-reply-composers D3).
  const targetIndex = visibleRows.findIndex((row) => row.id === request.recordId),
    { highlighted } = useTargetPin({
      list,
      scroller: scrollerNode,
      index: targetIndex,
      targetId: targetIndex >= 0 ? request.recordId : null,
      restored: state.restored,
      stopRef: pinStop,
    });
  useEffect(() => {
    if (!state.page || initialExpansion.current) return;
    initialExpansion.current = true;
    if (!state.restored) state.expand(request.recordId);
  }, [state.page, mount]);
  useInboxLayoutAnchor(scrollerNode, 'data-inbox-email', state.remember, pinStop, undefined, (id, offset) => {
    const index = visibleRows.findIndex((row) => row.id === id);
    if (index >= 0) list.current?.scrollToIndex({ index, align: 'start', offset: -offset, behavior: 'auto' });
  });
  const range = (range: ListRange) => {
    const row = visibleRows[Math.max(0, range.startIndex - firstIndex)];
    if (
      !initial.current &&
      initialLocation.current &&
      range.startIndex - firstIndex <= initialLocation.current.index &&
      range.endIndex - firstIndex >= initialLocation.current.index
    )
      initial.current = true;
    if (initial.current && row) {
      const node = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-inbox-email]') ?? [])].find(
        (element) => element.dataset.inboxEmail === row.id,
      );
      state.remember(
        row.id,
        node && scroller.current ? node.getBoundingClientRect().top - scroller.current.getBoundingClientRect().top : 0,
      );
    }
  };
  return (
    <div
      className={`inbox-email-history${compact ? ' inbox-email-history--compact' : ''}`}
      data-testid="inbox-email-history"
    >
      {compact &&
        selected &&
        createPortal(
          <div data-selected-email-actions={selected.id} data-message-action-scope>
            {messageActions(selected, true)}
          </div>,
          headerActions,
        )}
      {compact &&
        selected &&
        otherCount > 0 &&
        createPortal(
          <div className="reader-mail-history-strip">
            <span>{historyLabel}</span>
            <Button
              variant="ghost"
              size="compact"
              data-mail-history-toggle
              aria-expanded={showHistory}
              aria-controls={`email-history-${encodeURIComponent(request.recordId)}`}
              aria-label={`${showHistory ? 'Hide' : 'Show'} ${historyLabel}`}
              onClick={toggleHistory}
            >
              <Icon name={showHistory ? 'expand_less' : 'expand_more'} size={16} />
              {showHistory ? 'Hide' : 'Show'}
            </Button>
          </div>,
          headerHistory,
        )}
      {state.loading && <p role="status">Loading held email thread…</p>}
      {state.error && (
        <p role="alert">
          {state.error}{' '}
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              void state.refresh().then(() => {
                initial.current = false;
                initialLocation.current = null;
                initialExpansion.current = false;
                setMount((value) => value + 1);
              });
            }}
          >
            Retry
          </Button>
        </p>
      )}
      {state.changed && (
        <p role="status">
          Email thread changed.{' '}
          <Button
            variant="secondary"
            size="compact"
            onClick={() => {
              void state.refresh().then(() => {
                initial.current = false;
                initialLocation.current = null;
                initialExpansion.current = false;
                setMount((value) => value + 1);
              });
            }}
          >
            Refresh around selected email
          </Button>
        </p>
      )}
      {!!rows.length && (
        <Virtuoso
          key={mount}
          ref={list}
          scrollerRef={(node) => {
            scroller.current = node instanceof HTMLElement ? node : null;
            setScrollerNode(scroller.current);
          }}
          className="inbox-history-list"
          id={`email-history-${encodeURIComponent(request.recordId)}`}
          onScroll={(event) => {
            if (initial.current) rememberInboxScrollAnchor(event.currentTarget, 'data-inbox-email', state.remember);
          }}
          style={{ height: 'min(70vh, 720px)' }}
          data={visibleRows}
          firstItemIndex={firstIndex}
          computeItemKey={(_, row) => row.id}
          followOutput={false}
          rangeChanged={range}
          initialTopMostItemIndex={initialLocation.current ?? 0}
          components={{
            Header: () => (
              <div>
                <div className="inbox-history-boundary">
                  {state.page?.olderCursor ? (
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={state.busy}
                      onClick={() => void state.load('older')}
                    >
                      Load earlier
                    </Button>
                  ) : null}
                </div>
              </div>
            ),
            Footer: () => (
              <div className="inbox-history-boundary">
                {state.page?.newerCursor ? (
                  <Button
                    variant="secondary"
                    size="compact"
                    disabled={state.busy}
                    onClick={() => void state.load('newer')}
                  >
                    Load later
                  </Button>
                ) : (
                  <span>End of held thread</span>
                )}
              </div>
            ),
          }}
          itemContent={(_, row) => {
            const selectedInHeader = compact && row.id === request.recordId;
            const expanded = selectedInHeader || state.expanded.includes(row.id);
            return (
              <section
                className={`inbox-email chat-action-message${selectedInHeader ? ' inbox-email--selected' : ''}${highlighted === row.id ? ' reader-target--flash' : ''}`}
                data-message-action-scope
                data-inbox-email={row.id}
              >
                {row.id === request.recordId && (
                  <p className="inbox-attention-marker" data-testid="inbox-attention-marker">
                    Selected {contextLabel ?? 'cited'} email
                  </p>
                )}
                {!selectedInHeader && (
                  <div
                    className={`inbox-email__header chat-action-message${expanded ? ' inbox-email__header--expanded' : ''}`}
                  >
                    {messageActions(row)}
                    <button
                      type="button"
                      className="inbox-email-toggle"
                      aria-expanded={expanded}
                      aria-controls={`email-${encodeURIComponent(row.id)}`}
                      aria-label={`${expanded ? 'Collapse' : 'Expand'} email from ${row.from ?? row.who?.name ?? 'unknown sender'}`}
                      onClick={() => state.toggle(row.id)}
                    >
                      {expanded ? (
                        <span aria-hidden="true">▾</span>
                      ) : (
                        <span className="inbox-email-toggle__sender">
                          <span className="inbox-email-toggle__avatar" aria-hidden="true">
                            {(row.from ?? row.who?.name ?? '').trim().charAt(0).toLocaleUpperCase()}
                          </span>
                          <span>
                            {expanded ? '▾' : '▸'} {row.from ?? row.who?.name ?? 'Sender not recorded'}
                          </span>
                        </span>
                      )}
                      {!expanded && (
                        <time>
                          {row.timestamp === null ? 'Date not recorded' : formatRecordDate(row.timestamp, false)}
                        </time>
                      )}
                      {row.id !== request.recordId && <strong>{row.title ?? '(No subject)'}</strong>}
                      {!expanded && <span>{row.preview}</span>}
                    </button>
                  </div>
                )}
                {expanded && (
                  <div id={`email-${encodeURIComponent(row.id)}`}>
                    <EmailBody
                      recordId={row.id}
                      port={port}
                      selected={row.id === request.recordId}
                      headerOwnsEnvelope={selectedInHeader}
                      onDisplayed={() => callbacks.current.onDisplayed(row.id)}
                      onMailHeading={onHeading ? setMailHeading : undefined}
                    />
                  </div>
                )}
              </section>
            );
          }}
        />
      )}
    </div>
  );
}
function EmailBody({
  recordId,
  port,
  selected,
  headerOwnsEnvelope,
  onDisplayed,
  onMailHeading,
}: {
  recordId: string;
  port: ConversationReaderPort;
  selected: boolean;
  headerOwnsEnvelope: boolean;
  onDisplayed(): void;
  onMailHeading?: ((value: { recordId: string; mail: ReaderHeading['mail'] }) => void) | undefined;
}): JSX.Element {
  const inspection = useInspectedContent(recordId, 'content', undefined, port.inspect),
    node = useRef<HTMLDivElement>(null),
    callback = useRef(onDisplayed);
  const headingCallback = useRef(onMailHeading);
  headingCallback.current = onMailHeading;
  callback.current = onDisplayed;
  useEffect(() => {
    const detail = inspection.detail;
    if (!selected || !detail) return;
    if (detail.source !== 'gmail' && detail.source !== 'outlook-mail' && detail.source !== 'apple-mail') return;
    if (!Array.isArray(detail.participants)) return;
    headingCallback.current?.({
      recordId,
      mail: {
        origin: { source: detail.source, accountId: detail.accountId },
        participants: detail.participants,
        accountAddress: 'accountAddress' in detail ? (detail.accountAddress ?? null) : null,
      },
    });
  }, [selected, inspection.detail, recordId]);
  useEffect(() => {
    if (!selected || !inspection.detail || !node.current) return;
    // A displayed body counts at once (speed-inbox-and-unread D5); an offscreen one never does.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) callback.current();
    });
    observer.observe(node.current);
    return () => observer.disconnect();
  }, [selected, inspection.detail?.id]);
  return (
    <div ref={node} className="content-inspector">
      {inspection.error && (
        <Button variant="secondary" size="compact" onClick={() => void inspection.refresh()}>
          Retry email
        </Button>
      )}
      {/* Only the selected message fills the frame's "Open in …" link (unify-inbox-reader-headers D1). */}
      <ReaderSourceLinkOwnerContext.Provider value={selected}>
        <MailEnvelopeInHeaderContext.Provider value={headerOwnsEnvelope}>
          <InspectedContentReader inspection={inspection} embedded mailActions={false} />
        </MailEnvelopeInHeaderContext.Provider>
      </ReaderSourceLinkOwnerContext.Provider>
    </div>
  );
}
