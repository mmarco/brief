import { useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useChatState } from '../lib/chatState';
import { INBOX_VIEWS, INBOX_VIEW_PATHS, type InboxView } from '../../../shared/web/inboxConversations';

/**
 * Where an Inbox address goes before its page reads a list (consolidate-inbox-filters "Each Inbox view has its own
 * address"), or null when it opens as it is. An unknown view (or `/inbox/all`) opens All, and the old `unread=1` on
 * `/inbox` opens Unread, each keeping the source, account, record and group it names. Another named view keeps its
 * view and drops a stray `unread`, except Starred: `/inbox/starred?unread=1` is the address of Unread and Starred on
 * together (move-unread-starred-to-filters D1).
 */
export function inboxAddressRedirect(
  param: string | undefined,
  params: URLSearchParams,
): { pathname: string; search: string } | null {
  const named = param !== undefined && param !== 'all' && (INBOX_VIEWS as readonly string[]).includes(param);
  const flag = params.get('unread');
  if (named && param === 'starred' && (flag === null || flag === '1')) return null;
  if ((param === undefined || named) && flag === null) return null;
  const to: InboxView = named ? (param as InboxView) : flag === '1' ? 'unread' : 'all';
  const next = new URLSearchParams(params);
  next.delete('unread');
  const search = next.toString();
  return { pathname: INBOX_VIEW_PATHS[to], search: search ? `?${search}` : '' };
}

/**
 * A retired Chat catch-up address (consolidate-inbox-filters D3): `/chat`, `/chat/unread`, `/chat/threads` and
 * `/chat/drafts` open the Inbox view, keeping the record, group, source, account and `only` they name, and select the
 * Chat rail.
 */
export function RetiredChatRoute({ view }: { view: 'unread' | 'threads' | 'drafts' }): JSX.Element {
  const { search } = useLocation();
  const { selectMode } = useChatState();
  useEffect(() => selectMode('chat'), [selectMode]);
  return <Navigate replace to={{ pathname: INBOX_VIEW_PATHS[view], search }} />;
}
