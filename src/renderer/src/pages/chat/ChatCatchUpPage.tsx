import { Button } from '../../components/ui/button';
/**
 * Chat's Favorites page. Unread, Threads and Drafts & Sent are Inbox filters now (consolidate-inbox-filters); their
 * retired `/chat/*` addresses redirect into Inbox (`InboxRedirects.tsx`).
 */
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RootLink } from '../../components/NavigationLink.js';
import { chatMuted, type ChatFavorite, type ChatPage, type ChatScope } from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { ChatSourceSelector } from '../../components/chat/ChatSourceSelector';
import { chatFavoriteHref, MutedSign } from '../../components/chat/ChatRail';
function useCatchUpPage<T>(
  kind: string,
  run: (scope: ChatScope, cursor: string | undefined, lane: 'foreground' | 'background') => Promise<ChatPage<T>>,
): { page: ChatPage<T> | null; error: string; loading: boolean; next: () => void; first: () => void } {
  const { navigation, revision } = useChatState(),
    key = JSON.stringify([kind, navigation.sources, navigation.accountIds]),
    [cursor, setCursor] = useState<string | undefined>(),
    [state, setState] = useState<{ key: string; page: ChatPage<T> | null; loading: boolean; error: string }>({
      key: '',
      page: null,
      loading: true,
      error: '',
    }),
    [retry, setRetry] = useState(0),
    generation = useRef(0),
    scopeRef = useRef(key),
    completed = useRef<{ selection: string; revision: number; retry: number } | null>(null);
  if (scopeRef.current !== key) {
    scopeRef.current = key;
    if (cursor) setCursor(undefined);
  }
  const selection = JSON.stringify([key, cursor]);
  useEffect(() => {
    const ticket = ++generation.current;
    const lane =
      completed.current?.selection === selection &&
      completed.current.retry === retry &&
      completed.current.revision !== revision
        ? 'background'
        : 'foreground';
    setState((previous) => ({
      key: selection,
      page: lane === 'background' && previous.key === selection ? previous.page : null,
      loading: true,
      error: '',
    }));
    void run({ sources: navigation.sources, accountIds: navigation.accountIds }, cursor, lane)
      .then((page) => {
        if (generation.current !== ticket) return;
        completed.current = { selection, revision, retry };
        setState({ key: selection, page, loading: false, error: '' });
      })
      .catch((error) => {
        if (
          generation.current === ticket &&
          cursor &&
          error instanceof Error &&
          error.message.includes('chat-cursor-stale')
        ) {
          setCursor(undefined);
          return;
        }
        if (generation.current === ticket)
          setState((previous) => ({
            key: selection,
            page: lane === 'background' && previous.key === selection ? previous.page : null,
            loading: false,
            error: 'This list is unavailable. Retry or review source status.',
          }));
      });
    return () => {
      ++generation.current;
    };
  }, [key, cursor, revision, retry]);
  const visible = state.key === selection ? state : { page: null, loading: true, error: '' };
  return {
    page: visible.page,
    loading: visible.loading,
    error: visible.error,
    next: () => {
      if (visible.page?.nextCursor) setCursor(visible.page.nextCursor);
    },
    first: () => {
      if (cursor) setCursor(undefined);
      else setRetry((r) => r + 1);
    },
  };
}
function CatchUpFrame({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <main className="chat-page">
      <header className="chat-page-header">
        <h1>{title}</h1>
        <ChatSourceSelector />
      </header>
      <div className="chat-page-content" tabIndex={-1} data-message-action-scope>
        {children}
      </div>
    </main>
  );
}
function PageControls({
  page,
  loading,
  error,
  next,
  first,
}: {
  page: ChatPage<unknown> | null;
  loading: boolean;
  error: string;
  next: () => void;
  first: () => void;
}): JSX.Element {
  return (
    <>
      {loading && <p role="status">Loading…</p>}
      {error && (
        <p role="alert">
          {error}{' '}
          <Button variant="secondary" size="compact" onClick={first}>
            Retry
          </Button>
        </p>
      )}
      {page && (
        <div className="chat-page-controls">
          <span>{page.total.toLocaleString()} total</span>
          <Button variant="secondary" size="compact" onClick={first}>
            First page
          </Button>
          {page.nextCursor && (
            <Button variant="secondary" size="compact" onClick={next}>
              Next page
            </Button>
          )}
        </div>
      )}
    </>
  );
}
function favoriteOriginLabel(favorite: ChatFavorite): string {
  if (!favorite.origins?.includes('provider')) return 'Local favorite';
  if (favorite.target.kind === 'contact')
    return favorite.localId ? 'Google Contacts and Brief favorite' : 'Google Contacts favorite';
  return favorite.localId ? 'Provider and local favorite' : 'Provider favorite';
}

export function ChatFavoritesPage(): JSX.Element {
  const list = useCatchUpPage<ChatFavorite>('favorites', (scope, cursor, lane) =>
      brief(lane).chatFavorites({ scope, ...(cursor ? { cursor } : {}) }),
    ),
    [error, setError] = useState('');
  return (
    <CatchUpFrame title="Favorites">
      <p>Provider favorites and your local conversations, Contacts and saved searches.</p>
      <PageControls {...list} />
      {error && <p role="alert">{error}</p>}
      {list.page?.items.map((favorite) => (
        <article className="chat-list-card" key={favorite.id}>
          <RootLink
            to={chatFavoriteHref(favorite)}
            aria-disabled={!favorite.available}
            onClick={(event) => {
              if (!favorite.available) event.preventDefault();
            }}
          >
            {favorite.label}
          </RootLink>
          {chatMuted(favorite.mute) && <MutedSign />}
          {!favorite.available && <p>Destination unavailable.</p>}
          <p>{favoriteOriginLabel(favorite)}</p>
          {/* A conversation favorite that only Slack starred is removed in Brief too: a Brief-local "not starred"
              choice that sends nothing to Slack (chat-favorites; unify-inbox-stars D4). */}
          {(favorite.localId || favorite.target.kind === 'conversation') && (
            <Button
              variant="secondary"
              size="compact"
              onClick={() =>
                void (
                  favorite.localId
                    ? brief().removeChatFavorite(favorite.localId)
                    : brief().setChatFavorite(favorite.target, false)
                ).catch(() => setError('Could not remove this favorite.'))
              }
            >
              {favorite.target.kind === 'contact' ? 'Remove favorite in Brief' : 'Remove favorite'}
            </Button>
          )}
        </article>
      ))}
      {list.page?.total === 0 && (
        <p className="chat-empty">
          No favorites yet. Favorite a conversation, a Contact or the current main Search query.
        </p>
      )}
    </CatchUpFrame>
  );
}
