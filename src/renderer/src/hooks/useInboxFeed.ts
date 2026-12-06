/**
 * Inbox's "All sources" feed (inbox-all-sources, src/db/inbox/inboxFeed.ts): every
 * account of mail and chats merged newest first, paged 50 at a time with the
 * same pager, Back restore and quiet refresh as one source's list
 * (useInspectedList). Coverage comes from the caller's summaries. Under
 * `unread` (inbox-unread-filter) it lists unread items only, a feed of its
 * own whose total is the accounts' unread counts.
 */
import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { INBOX_FEED_SOURCES, type InspectionItem, type InspectionSummary } from '../../../shared/web/sourceInspection';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';
import {
  LIST_PAGE_SIZE,
  createPositionStore,
  useCursorPages,
  usePositionForVisit,
  useSavedPosition,
  type CursorPages,
} from '../lib/useCursorPages';

export interface InboxFeed {
  /** The feed's accounts, from the summaries: every mail and chat account with records Brief can show. */
  accounts: InspectionSummary[];
  pages: CursorPages<InspectionItem>;
  rows: InspectionItem[];
  /** The stored count the page label reads (unread items under the filter), or null while coverage is unknown. */
  total: number | null;
  /** The feed's unread items, whether or not the filter is on, or null while unknown. */
  unreadTotal: number | null;
  loading: boolean;
  ready: boolean;
  rowsStale: boolean;
  restoreFocusId: string | null;
  error: string;
  reload: () => void;
  remember: (id: string) => void;
}

const FEED = new Set<string>(INBOX_FEED_SOURCES);
// Where the feed was, per history entry, as for one source's list.
const savedPositions = createPositionStore(16);

export function useInboxFeed(
  enabled: boolean,
  summaries: readonly InspectionSummary[],
  summariesReady: boolean,
  historyKey = '',
  visit = '',
  unread = false,
  unreadCounts: ReadonlyMap<string, number> = new Map(),
): InboxFeed {
  const accounts = summaries.filter(
    (value) => FEED.has(value.source) && value.accountId !== null && value.phase !== 'cleanup-pending',
  );
  const filter = unread ? ['unread'] : [];
  const key = JSON.stringify(['inbox-all', visit, ...filter]);
  const slot = `${historyKey}|inbox-all${unread ? '|unread' : ''}`;
  const saved = usePositionForVisit(savedPositions, slot);
  const read = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') =>
      (lane === 'background' ? brief('background') : brief())
        .listInboxFeed({ limit: LIST_PAGE_SIZE, ...(cursor ? { cursor } : {}), ...(unread ? { unread: true } : {}) })
        .then((page) => ({ items: page.rows, nextCursor: page.nextCursor })),
    [unread],
  );
  const pages = useCursorPages<InspectionItem>({ key, read, enabled: enabled && summariesReady, restore: saved });
  const { remember } = useSavedPosition(savedPositions, slot, pages, enabled);

  // Any feed account's data changing re-reads page 1 quietly and marks a later page stale.
  const unreadTotal = summariesReady
    ? accounts.reduce((sum, value) => sum + (unreadCounts.get(value.accountId ?? '') ?? 0), 0)
    : null;
  const total = unread ? unreadTotal : summariesReady ? accounts.reduce((sum, value) => sum + value.count, 0) : null;
  const [revision, setRevision] = useState(0);
  const feedAccounts = accounts.map((value) => value.accountId).join('|');
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId === 'contacts' || feedAccounts.split('|').includes(change.accountId ?? ''))
          setRevision((value) => value + 1);
      },
      [feedAccounts],
    ),
  );
  const seen = useRef<{ total: number | null; revision: number } | null>(null);
  const changed = pages.changed;
  useEffect(() => {
    const before = seen.current;
    seen.current = { total, revision };
    if (!enabled || !before) return;
    if (before.total === total && before.revision === revision) return;
    changed();
  }, [enabled, total, revision, changed]);

  return {
    accounts,
    pages,
    rows: pages.rows,
    total,
    unreadTotal,
    loading: enabled && (!summariesReady || !pages.loaded || pages.loading),
    ready: pages.loaded,
    rowsStale: pages.stale,
    restoreFocusId: pages.restoredFocusId,
    error: pages.error,
    reload: pages.refresh,
    remember,
  };
}
