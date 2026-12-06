import { Button, IconButton } from './ui/button';
import { useLocation } from 'react-router-dom';
import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler } from 'react';
import { NavigationNavLink as NavLink } from './NavigationLink.js';
import {
  useNavigationNavigate,
  useOptionalNavigationHistory,
  useNavigationVisitStore,
} from '../lib/navigationHistoryContext.js';
import type { ChatSummary } from '../../../shared/web/types.js';
import { relativeTime } from '../lib/relativeTime.js';
import { formatListDate } from '../lib/listDate.js';
import { Icon } from './ui/Icon.js';
import {
  createPositionStore,
  LIST_PAGE_SIZE,
  useCursorPages,
  usePositionForVisit,
  useSavedPosition,
} from '../lib/useCursorPages.js';

/** Rows past this count scroll in a virtualized list rather than all at once. */
export const VIRTUALIZE_AFTER = 50;

export const CHATS_COPY = {
  heading: 'Saved conversations',
  empty: 'No saved questions yet.',
  removedSources: 'Some sources are no longer in Brief',
  confirmDelete: 'Delete this brief conversation and its saved sources?',
  deleteFailed: 'Could not delete this brief conversation. It and its saved sources are still here:',
} as const;

export { relativeTime };

interface RowProps {
  chat: ChatSummary;
  /** Injected so a test can pin it; the column passes one value per render. */
  now: number;
  onDelete: (chatId: string) => void;
  onNavigate?: MouseEventHandler<HTMLAnchorElement> | undefined;
}

export function ChatRow({ chat, now, onDelete, onNavigate }: RowProps): JSX.Element {
  return (
    <li className="chats__row" data-testid={`chat-row-${chat.id}`}>
      <NavLink
        intent="drilldown"
        to={`/ask/${encodeURIComponent(chat.id)}`}
        className="chats__link"
        onClick={onNavigate}
      >
        <span className="chats__text">
          <span className="chats__title">{chat.openingQuestion ?? chat.title}</span>
          {chat.answerPreview && <span className="chats__preview">{chat.answerPreview}</span>}
        </span>
        <span className="chats__meta">
          {formatListDate(chat.lastActiveAt, false, now)}
          {chat.streaming && <span className="chats__streaming" aria-label="answering" />}
          {chat.hasRemovedSources && (
            <span className="chats__dot" title={CHATS_COPY.removedSources} data-testid={`chat-removed-${chat.id}`}>
              ●
            </span>
          )}
        </span>
        <span className="brief-visually-hidden">{chat.messageCount} messages</span>
      </NavLink>
      <IconButton
        variant="ghost"
        type="button"
        className="chats__delete"
        data-testid={`chat-delete-${chat.id}`}
        label={`Delete chat: ${chat.title}`}
        title="Delete chat"
        onClick={() => onDelete(chat.id)}
      >
        <Icon name="close" size={16} />
      </IconButton>
    </li>
  );
}

export interface ChatsColumnProps {
  /** "Now" for the relative times. Tests pin it; the app reads the clock. */
  now?: number;
  onNewConversation?: (() => void) | undefined;
  onEmptyChange?: ((empty: boolean) => void) | undefined;
  onNavigate?: (() => void) | undefined;
  collapsedConversation?: { id: string; reopen(): void } | undefined;
}
export function briefDateGroup(timestamp: number, now: number): string {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const week = new Date(today);
  week.setDate(week.getDate() - ((week.getDay() + 6) % 7));
  return timestamp >= today.getTime()
    ? 'Today'
    : timestamp >= yesterday.getTime()
      ? 'Yesterday'
      : timestamp >= week.getTime()
        ? 'This week'
        : 'Earlier';
}

const positions = createPositionStore();
const SCROLL_SLOT = 'assistant:list-scroll';

export function ChatsColumn({
  now: nowProp,
  onNavigate,
  onNewConversation,
  onEmptyChange,
  collapsedConversation,
}: ChatsColumnProps): JSX.Element {
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set());
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const navigate = useNavigationNavigate('root');
  const location = useLocation();
  const navigation = useOptionalNavigationHistory();
  const visits = useNavigationVisitStore();
  const positionSlot = navigation?.visitId ?? 'assistant';
  const restore = usePositionForVisit(positions, positionSlot);
  const pages = useCursorPages<ChatSummary>({
    key: 'assistant',
    restore,
    read: async (cursor, lane) => {
      const page = await (lane === 'background' ? brief('background') : brief()).listChats({ cursor });
      return { items: page.rows, nextCursor: page.nextCursor };
    },
  });
  const { loaded, error, loading, refresh, changed } = pages;
  const rows = pages.rows.filter((row) => !deleted.has(row.id));
  const scroll = useRef<HTMLDivElement>(null);
  const now = nowProp ?? Date.now();
  const { remember } = useSavedPosition(positions, positionSlot, pages);
  const restoring = useRef(true);
  useLayoutEffect(() => {
    if (!restoring.current || !loaded || !scroll.current) return;
    restoring.current = false;
    const offset = navigation ? visits.get<number>(navigation.visitId, SCROLL_SLOT) : undefined;
    if (offset !== undefined) scroll.current.scrollTop = offset;
  }, [loaded, navigation?.visitId, visits]);
  useLayoutEffect(() => {
    if (scroll.current && pages.turns > 0) scroll.current.scrollTop = 0;
  }, [pages.turns]);
  useEffect(() => onEmptyChange?.(loaded && !error && rows.length === 0), [loaded, error, rows.length, onEmptyChange]);

  useEffect(() => brief().onChatsChanged(changed), [changed]);

  const onDelete = useCallback(
    (chatId: string) => {
      if (!window.confirm(CHATS_COPY.confirmDelete)) return;
      void brief()
        .deleteChat(chatId)
        .then(() => {
          setDeleted((previous) => new Set([...previous, chatId]));
          refresh();
          if (location.pathname === `/ask/${encodeURIComponent(chatId)}`) navigate('/ask');
        })
        .catch((e: unknown) => {
          // A delete that throws used to close the dialog and do nothing at all.
          // Say so: the chat, and its copies of every source, are still here.
          setDeleteError(e instanceof Error ? e.message : String(e));
        });
    },
    [refresh, navigate, location.pathname],
  );

  return (
    <section
      className="chats assistant-list brief-inbox__list-pane"
      aria-label={CHATS_COPY.heading}
      data-testid="chats-column"
    >
      <header className="assistant-list__header">
        <h2 tabIndex={-1}>Assistant</h2>
        {rows.length > 0 && (
          <Button size="compact" onClick={onNewConversation ?? (() => navigate('/ask?new=1'))}>
            <Icon name="edit_square" size={16} /> New conversation
          </Button>
        )}
      </header>
      <div
        className="brief-history-links assistant-list__scroll"
        ref={scroll}
        onScroll={(event) => {
          if (navigation) visits.set(navigation.visitId, SCROLL_SLOT, event.currentTarget.scrollTop);
        }}
      >
        {deleteError !== null && (
          <p role="alert" className="chats__error" data-testid="chats-delete-error">
            {CHATS_COPY.deleteFailed} {deleteError}
          </p>
        )}
        {!loaded && (
          <p className="chats__empty" role="status">
            Loading saved conversations…
          </p>
        )}
        {!!error && (
          <p className="chats__empty" role="status">
            Saved conversations are unavailable.{' '}
            <Button size="compact" variant="ghost" disabled={loading} onClick={pages.retry}>
              Retry
            </Button>
          </p>
        )}
        {loaded && !error && rows.length === 0 && <p className="chats__empty">{CHATS_COPY.empty}</p>}
        <ul className="chats__list">
          {rows.map((chat, i) => (
            <li key={chat.id} className="brief-history-entry">
              {(i === 0 ||
                briefDateGroup(rows[i - 1]!.lastActiveAt, now) !== briefDateGroup(chat.lastActiveAt, now)) && (
                <h3 className={i === 0 ? 'chat-rail-heading chat-rail-heading--first' : 'chat-rail-heading'}>
                  {briefDateGroup(chat.lastActiveAt, now)}
                </h3>
              )}
              <ul>
                <ChatRow
                  chat={chat}
                  now={now}
                  onDelete={onDelete}
                  onNavigate={(event) => {
                    if (
                      event.defaultPrevented ||
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    if (collapsedConversation?.id === chat.id) {
                      event.preventDefault();
                      collapsedConversation.reopen();
                      return;
                    }
                    remember(chat.id);
                    onNavigate?.();
                  }}
                />
              </ul>
            </li>
          ))}
        </ul>
      </div>
      {(rows.length > 0 || pages.hasPrevious) && (
        <footer className="assistant-list__footer" aria-label="Saved conversation pages">
          <span aria-live="polite">
            {pages.index * LIST_PAGE_SIZE + (rows.length ? 1 : 0)}–{pages.index * LIST_PAGE_SIZE + rows.length}
            {pages.hasNext ? '' : ` of ${pages.index * LIST_PAGE_SIZE + rows.length}`}{' '}
            {rows.length === 1 ? 'session' : 'sessions'}
          </span>
          <div>
            {pages.stale && (
              <Button variant="ghost" size="compact" onClick={() => refresh()}>
                Refresh
              </Button>
            )}
            <IconButton
              variant="ghost"
              size="compact"
              label="Previous conversations"
              disabled={!pages.hasPrevious || loading}
              onClick={pages.previous}
            >
              <Icon name="chevron_left" size={16} />
            </IconButton>
            <IconButton
              variant="ghost"
              size="compact"
              label="Next conversations"
              disabled={!pages.hasNext || loading}
              onClick={pages.next}
            >
              <Icon name="chevron_right" size={16} />
            </IconButton>
          </div>
        </footer>
      )}
    </section>
  );
}
