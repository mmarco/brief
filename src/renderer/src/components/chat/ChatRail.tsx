import { ContactProfileHover } from '../ContactProfileHover';
import { focusNewComposer, startFreshNewMessage } from '../../lib/composeRegistry';
import { useLocation } from 'react-router-dom';
import { Button } from '../ui/button';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { NavigationNavLink as NavLink, RootLink as Link } from '../NavigationLink.js';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import {
  chatMuted,
  conversationHref,
  type ChatFavorite,
  type ChatPage,
  type SourceConversation,
} from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { navigationScopeKey, type RailMode } from '../../lib/chatNavigationCache';
import { searchHref } from '../../lib/searchAskLink';
import { Icon } from '../ui/Icon';
import { ChatSourceLogo } from './ChatSourceLogo';
import { CHAT_SOURCE_LABELS, ChatSourceSelector } from './ChatSourceSelector';
import { RailTip } from '../sidebar/RailTip';
import { VIRTUALIZE_AFTER } from '../ChatsColumn';
export function chatFavoriteHref(favorite: ChatFavorite): string {
  const target = favorite.target;
  return target.kind === 'conversation'
    ? conversationHref(target.conversation)
    : target.kind === 'contact'
      ? `/contact/${encodeURIComponent(target.contactId)}`
      : searchHref(target.query, null, undefined, target.contactId);
}
export function MutedSign(): JSX.Element {
  return (
    <span className="chat-rail-mute" role="img" aria-label="Muted" title="Muted">
      <Icon name="notifications_off" size={16} />
    </span>
  );
}
export function conversationIcon(kind: SourceConversation['kind'] | undefined): string {
  return kind === 'channel' ? 'tag' : kind === 'private' ? 'lock' : kind === 'group' ? 'group' : 'person';
}
export function ConversationRailRow({
  conversation,
  onNavigate,
}: {
  conversation: SourceConversation;
  onNavigate: () => void;
}): JSX.Element {
  const muted = chatMuted(conversation.mute);
  return (
    <NavLink
      intent="root"
      data-conversation-kind={conversation.kind}
      data-account-id={conversation.accountId}
      data-navigation-key={JSON.stringify([
        conversation.source,
        conversation.accountId,
        conversation.nativeConversationId,
      ])}
      className={`sidebar__link chat-rail-row${conversation.unread && !muted ? ' chat-rail-row--unread' : ''}${muted ? ' chat-rail-row--muted' : ''}`}
      to={conversationHref(conversation)}
      onClick={onNavigate}
      title={`${conversation.label} · ${conversation.coverage?.label || CHAT_SOURCE_LABELS[conversation.source]}${muted ? ' · Muted' : ''}${conversation.archived ? ' · Archived' : ''}${!conversation.enabled ? ' · Retained' : ''}`}
    >
      <Icon name={conversationIcon(conversation.kind)} size={18} />
      <span className="chat-rail-row__label">{conversation.label}</span>
      {muted && <MutedSign />}
      <ChatSourceLogo source={conversation.source} channel />
      {conversation.unread > 0 && <span className="chat-rail-count">{conversation.unread}</span>}
    </NavLink>
  );
}
function ConversationSection({ onNavigate }: { onNavigate: () => void }): JSX.Element {
  const section = 'recent';
  const { navigation, cache, ready } = useChatState();
  const mode = cache.modes[section],
    scopeKey = navigationScopeKey(navigation);
  const entry = cache.entry(navigation, section, mode),
    page = entry.page as ChatPage<SourceConversation> | null;
  const root = useRef<HTMLDivElement>(null),
    virtuoso = useRef<VirtuosoHandle>(null),
    anchor = useRef<string | null>(null),
    [parent, setParent] = useState<HTMLElement | null>(null);
  const position = useRef<{ key: string; top: number; focus: string | null } | null>(null);
  // Main's order, as it returned it: the rail never sorts rows again (unify-teams-shared-surfaces task 4.3).
  const rows = page?.items ?? [],
    identity = (row: SourceConversation) => JSON.stringify([row.source, row.accountId, row.nativeConversationId]);
  const subscribe = useCallback(
    (changed: () => void) =>
      cache.subscribe(() => {
        const host = root.current,
          scroll = host?.closest<HTMLElement>('.chat-rail-body');
        const visible =
          host &&
          [...host.querySelectorAll<HTMLElement>('[data-navigation-key]')].find(
            (row) => row.getBoundingClientRect().bottom > (scroll?.getBoundingClientRect().top ?? 0),
          );
        if (visible)
          position.current = {
            key: visible.dataset.navigationKey!,
            top: visible.getBoundingClientRect().top,
            focus: host?.contains(document.activeElement)
              ? ((document.activeElement as HTMLElement).dataset.navigationKey ?? null)
              : null,
          };
        changed();
      }),
    [cache],
  );
  useSyncExternalStore(subscribe, cache.snapshot);
  useLayoutEffect(() => {
    setParent(root.current?.closest<HTMLElement>('.chat-rail-body') ?? null);
  }, []);
  useEffect(() => {
    if (ready !== false) void cache.ensure(navigation, section, mode);
  }, [cache, scopeKey, section, mode, ready]);
  useLayoutEffect(() => {
    if (anchor.current && page) {
      const index = rows.findIndex((row) => identity(row) === anchor.current);
      if (index >= 0) virtuoso.current?.scrollToIndex({ index, align: 'start' });
    }
    const saved = position.current;
    position.current = null;
    if (saved && parent && root.current) {
      const nodes = [...root.current.querySelectorAll<HTMLElement>('[data-navigation-key]')],
        row = nodes.find((node) => node.dataset.navigationKey === saved.key);
      if (row) parent.scrollTop += row.getBoundingClientRect().top - saved.top;
      if (saved.focus) nodes.find((node) => node.dataset.navigationKey === saved.focus)?.focus({ preventScroll: true });
    }
  }, [page, parent]);
  const switchMode = (next: RailMode): void => {
    anchor.current = null;
    position.current = null;
    cache.setMode(section, next);
  };
  return (
    <section
      aria-label={mode === 'recent' ? 'Recent · 15 most recent' : 'Recent · all alphabetically'}
      aria-busy={entry.loading}
    >
      <h2 className="chat-rail-heading chat-rail-heading--recent">Recent</h2>
      <div ref={root} data-testid="chat-recent-list">
        {rows.length > VIRTUALIZE_AFTER ? (
          <Virtuoso
            ref={virtuoso}
            {...(parent ? { customScrollParent: parent } : { style: { height: 320 } })}
            data={rows}
            computeItemKey={(_index, row) => identity(row)}
            rangeChanged={({ startIndex }) => {
              anchor.current = rows[startIndex] ? identity(rows[startIndex]!) : null;
            }}
            itemContent={(_index, row) => <ConversationRailRow conversation={row} onNavigate={onNavigate} />}
          />
        ) : (
          rows.map((row) => <ConversationRailRow key={identity(row)} conversation={row} onNavigate={onNavigate} />)
        )}
      </div>
      {!page && entry.loading && (
        <p className="chat-rail-note" role="status">
          Loading conversations…
        </p>
      )}
      {page && !rows.length && <p className="chat-rail-note">No recent conversations in this selection.</p>}
      {entry.error && (
        <p role="status" className="chat-rail-note">
          {entry.error}
          <Button className="chat-rail-more" onClick={() => void cache.retry(navigation, section, mode)}>
            Retry conversations
          </Button>
        </p>
      )}
      {mode === 'all' && page?.nextCursor && (
        <Button
          className="chat-rail-more"
          disabled={entry.loading}
          onClick={() => void cache.ensure(navigation, section, mode, true)}
        >
          {entry.loading ? 'Loading…' : 'More conversations'}
        </Button>
      )}
      {(mode === 'all' || !!page?.total || rows.length > 0) && (
        <Button
          className="chat-rail-more"
          aria-label={`${mode === 'recent' ? 'Show all' : 'Show recent'} conversations`}
          aria-pressed={mode === 'all'}
          onClick={() => switchMode(mode === 'recent' ? 'all' : 'recent')}
        >
          {mode === 'recent' ? 'Show all' : 'Show recent'}
        </Button>
      )}
    </section>
  );
}
/** Every favorite in the scope, alphabetically, 50 a page (REV-19): no age cutoff, no hidden count, no clock. */
function FavoritesSection({ onNavigate }: { onNavigate: () => void }): JSX.Element {
  const { navigation, cache, ready, summaries } = useChatState(),
    scopeKey = navigationScopeKey(navigation);
  useSyncExternalStore(cache.subscribe, cache.snapshot);
  const entry = cache.entry(navigation, 'favorites'),
    page = entry.page,
    rows = (page?.items ?? []) as ChatFavorite[];
  const root = useRef<HTMLDivElement>(null),
    [parent, setParent] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setParent(root.current?.closest<HTMLElement>('.chat-rail-body') ?? null);
  }, []);
  useEffect(() => {
    if (ready !== false) void cache.ensure(navigation, 'favorites');
  }, [cache, scopeKey, ready]);
  const expanded = !!page && !!entry.first && rows.length > entry.first.count;
  const accountLabel = ({ source, accountId }: Pick<SourceConversation, 'source' | 'accountId'>) =>
    summaries.find((row) => row.source === source && row.accountId === accountId)?.label || CHAT_SOURCE_LABELS[source];
  const renderRow = (favorite: ChatFavorite): JSX.Element => (
    <ContactProfileHover
      className="contact-profile-inline"
      interactiveChild
      key={favorite.id}
      contacts={
        favorite.available && favorite.target.kind === 'contact'
          ? [{ id: favorite.target.contactId, displayName: favorite.label }]
          : []
      }
    >
      <Link
        className="sidebar__link chat-rail-row"
        to={chatFavoriteHref(favorite)}
        aria-disabled={!favorite.available}
        onClick={(event) => {
          if (!favorite.available) event.preventDefault();
          else onNavigate();
        }}
        title={`${favorite.label}${favorite.target.kind === 'conversation' ? ` · ${accountLabel(favorite.target.conversation)}` : ''}${!favorite.available ? ' · unavailable' : ''}`}
      >
        <Icon
          name={
            favorite.target.kind === 'search'
              ? 'search'
              : favorite.target.kind === 'contact'
                ? 'person'
                : conversationIcon(favorite.conversationKind)
          }
          size={18}
        />
        <span className="chat-rail-row__label">{favorite.label}</span>
        {chatMuted(favorite.mute) && <MutedSign />}
        {favorite.target.kind === 'conversation' && (
          <ChatSourceLogo source={favorite.target.conversation.source} channel />
        )}
      </Link>
    </ContactProfileHover>
  );
  return (
    <section aria-label="Favorites" aria-busy={entry.loading}>
      <div className="chat-rail-heading chat-rail-heading--favorites">
        <h2>Favorites</h2>
        <ChatSourceSelector />
      </div>
      <div ref={root} data-testid="chat-favorite-list">
        {rows.length > VIRTUALIZE_AFTER ? (
          <Virtuoso
            {...(parent ? { customScrollParent: parent } : { style: { height: 320 } })}
            data={rows}
            computeItemKey={(_index, row) => row.id}
            itemContent={(_index, row) => renderRow(row)}
          />
        ) : (
          rows.map(renderRow)
        )}
      </div>
      {!page && entry.loading && (
        <p className="chat-rail-note" role="status">
          Loading favorites…
        </p>
      )}
      {entry.error && (
        <p role="status" className="chat-rail-note">
          Favorites unavailable.
          <Button className="chat-rail-more" onClick={() => void cache.retry(navigation, 'favorites', 'recent')}>
            Retry favorites
          </Button>
        </p>
      )}
      {!!page?.nextCursor && (
        <Button
          className="chat-rail-more"
          aria-label="Show more favorites"
          disabled={entry.loading}
          onClick={() => void cache.ensure(navigation, 'favorites', 'recent', true)}
        >
          {entry.loading ? 'Loading…' : 'Show more'}
        </Button>
      )}
      {expanded && (
        <Button
          className="chat-rail-more"
          aria-label="Show fewer favorites"
          onClick={() => cache.firstPage(navigation, 'favorites')}
        >
          Show less
        </Button>
      )}
    </section>
  );
}
/**
 * New message: the first entry of the left navigation, above Priorities (AppShell). `collapsed` is the icon rail,
 * where the label is hidden and shows as a tooltip.
 */
export function NewMessageLink({
  onNavigate,
  collapsed = false,
}: {
  onNavigate: () => void;
  collapsed?: boolean;
}): JSX.Element {
  const { pathname, search } = useLocation();
  return (
    <RailTip label="New message" show={collapsed}>
      <NavLink
        to="/chat/new?compose=message"
        intent="drilldown"
        className="chat-new-button brief-ui-button"
        onClick={(event) => {
          onNavigate();
          if (pathname === '/inbox/compose' && focusNewComposer()) event.preventDefault();
          if (pathname === '/chat/new' && new URLSearchParams(search).get('compose') === 'message') {
            // The page's message was sent: start a new message. With a message in progress, focus it.
            if (!startFreshNewMessage() && !focusNewComposer()) {
              const panel = document.querySelector('[data-testid="message-compose"]');
              (panel?.querySelector<HTMLElement>('textarea') ?? panel?.querySelector<HTMLElement>('select'))?.focus();
            }
            event.preventDefault();
          }
        }}
      >
        <Icon name="edit_square" size={16} />
        <span className="sidebar__label">New message</span>
      </NavLink>
    </RailTip>
  );
}
export function ChatRail({ onNavigate }: { onNavigate: () => void }): JSX.Element {
  const { cache, error } = useChatState();
  useSyncExternalStore(cache.subscribe, cache.snapshot);
  return (
    <>
      <FavoritesSection onNavigate={onNavigate} />
      <ConversationSection onNavigate={onNavigate} />
      {error && (
        <p role="status" className="chat-rail-note">
          {error}
        </p>
      )}
    </>
  );
}
