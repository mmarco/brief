import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  INSPECTION_SOURCES,
  INBOX_FEED_SOURCES,
  type InspectionItem,
  type InspectionSource,
  type InspectionSummary,
} from '../../../shared/web/sourceInspection';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';
import { READ_STATE_CHANGED } from '../lib/useInboxFilterCounts';
import { useSourceSyncStatus } from '../lib/useSourceSyncStatus';
import {
  LIST_PAGE_SIZE,
  createPositionStore,
  useCursorPages,
  usePositionForVisit,
  useSavedPosition,
  type CursorPages,
} from '../lib/useCursorPages';

export interface InspectedList {
  source: InspectionSource;
  summaries: InspectionSummary[];
  summariesReady: boolean;
  /** Source/account coverage has resolved, independently of Standard Inbox counts. */
  coverageReady: boolean;
  summariesStale: boolean;
  accounts: InspectionSummary[];
  summary: InspectionSummary | undefined;
  account: string | undefined;
  key: string;
  /** The page shown: at most LIST_PAGE_SIZE rows, with its controls' state. */
  pages: CursorPages<InspectionItem>;
  rows: InspectionItem[];
  /** The stored count the page label reads (the unread count under Inbox's Unread filter), or null while coverage is unknown. */
  total: number | null;
  /** Inbox only: each account's unread Inbox items (inbox-unread-filter), read with the eligible counts. */
  unreadCounts: ReadonlyMap<string, number>;
  loading: boolean;
  ready: boolean;
  rowsStale: boolean;
  /** The row to focus after Back restored this page. */
  restoreFocusId: string | null;
  error: string;
  setError: (message: string) => void;
  /** Re-read coverage and the page shown. */
  reload: () => void;
  /** Remember the row being opened, so Back focuses it on the same page. */
  remember: (id: string) => void;
  syncStatuses: ReturnType<typeof useSourceSyncStatus>;
}

// Where each list was, per history entry: Back to that entry returns to the
// same page; a sidebar visit is a new entry and starts on page 1.
const savedPositions = createPositionStore(16);
const INITIAL_COUNT_RETRY_DELAYS = [2000, 4000, 8000] as const;
const STEADY_COUNT_RETRY_MS = 30_000;
/** Coverage re-reads on change events; this read catches one the window missed. */
export const SUMMARY_FALLBACK_MS = 30_000;
/**
 * While an account imports and its coverage keeps moving, coverage re-reads
 * this often: a run announces its commits only when it ends, and a first
 * import can take minutes. An account that only says it imports (a lost
 * session, a Slack picker never saved) moves nothing, so it gets the fallback.
 */
export const SUMMARY_IMPORTING_MS = 5_000;
/** An import commits in lumps: the 5 s cadence outlasts this many reads that show no movement. */
export const SUMMARY_IMPORTING_STILL_READS = 3;
/**
 * How long after the first change hint coverage re-reads. A throttle, not a
 * debounce: later hints share the pending read and never push it back, so a
 * burst of commits still moves coverage, at most about twice a second.
 */
export const SUMMARY_HINT_DELAY_MS = 500;

/**
 * One selected source/account at a time. The caller owns URL state and row
 * rendering. `active` false keeps coverage current but reads no page (Inbox's
 * All sources shows the merged feed instead, useInboxFeed). `unread` (Inbox
 * only) lists unread Inbox items: a list of its own, with its own pages.
 */
export function useInspectedList(
  selectedSource: string | null,
  selectedAccount: string | null,
  historyKey = '',
  visit = '',
  active = true,
  mode: 'content' | 'inbox' = 'content',
  unread = false,
): InspectedList {
  const source: InspectionSource = INSPECTION_SOURCES.includes(selectedSource as InspectionSource)
    ? (selectedSource as InspectionSource)
    : 'gmail';
  const [storedSummaries, setStoredSummaries] = useState<InspectionSummary[]>([]);
  const [storedSummariesReady, setStoredSummariesReady] = useState(false);
  const [summariesStale, setSummariesStale] = useState(false);
  const [counts, setCounts] = useState<Map<string, number>>(new Map());
  const [unreadCounts, setUnreadCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const [countsReady, setCountsReady] = useState(mode === 'content');
  const [countsStale, setCountsStale] = useState(false);
  const [error, setError] = useState('');
  const [coverageError, setCoverageError] = useState('');
  const [countsError, setCountsError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [sourceRevision, setSourceRevision] = useState(0);
  const explicitCountsRefresh = useRef(false);
  const syncStatuses = useSourceSyncStatus();
  const inboxAccounts = storedSummaries
    .filter((row) => row.accountId && INBOX_FEED_SOURCES.includes(row.source as (typeof INBOX_FEED_SOURCES)[number]))
    .map((row) => row.accountId)
    .join('|');

  // Coverage re-reads when something changes it, not on a clock (refactoring-roadmap-2026-10 D6):
  // a source commit, a read choice, or a connector or retention change, after SUMMARY_HINT_DELAY_MS;
  // otherwise once per SUMMARY_FALLBACK_MS for an event the window missed, or SUMMARY_IMPORTING_MS
  // while a connected importing account's coverage moves (and for SUMMARY_IMPORTING_STILL_READS reads
  // after it last moved). Until coverage first loads, a failed read retries after 2, 4 and 8 s; after
  // that a failure keeps the held coverage, marked stale, until the next event or fallback read. One
  // read is in flight at a time; a hint that arrives during it reads once more after it.
  useEffect(() => {
    let live = true;
    let latest = 0;
    let pending = false;
    let again = false;
    // Fast reads left: reset when an importing account's coverage moves, spent by reads that show none.
    let fastReads = 0;
    // What the previous read showed of each importing account, so one that moves nothing gets the 30 s read.
    let shown = new Map<string, string>();
    let loaded = false;
    let failures = 0;
    let hintTimer: number | undefined;
    let next: number | undefined;
    const clear = (timer: number | undefined): undefined => {
      if (timer !== undefined) window.clearTimeout(timer);
      return undefined;
    };
    const update = (): void => {
      hintTimer = clear(hintTimer);
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      next = clear(next);
      const token = ++latest;
      void Promise.resolve()
        .then(() => (loaded ? brief('background') : brief()).inspectionSummaries())
        .then((value) => {
          if (live && token === latest) {
            // Only a connected account still imports (a cancelled or disconnected one can keep the phase),
            // and only what an import commits (records, bodies) of the importing accounts themselves earns
            // the faster cadence: another account's check, a check that commits nothing but moves
            // lastSuccess, or an account that merely starts reporting 'importing' (an Apple Calendar
            // re-walk, a Slack pause ending) must not, or an idle Inbox would read every 5 s.
            const importing = new Map(
              value
                .filter((row) => row.enabled && row.phase === 'importing')
                .map((row) => [`${row.source}:${row.accountId ?? ''}`, `${row.count}:${row.pendingBodies}`]),
            );
            const moved = [...importing].some(([key, data]) => shown.has(key) && shown.get(key) !== data);
            if (importing.size === 0) fastReads = 0;
            else if (moved) fastReads = SUMMARY_IMPORTING_STILL_READS;
            else if (fastReads > 0) fastReads -= 1;
            shown = importing;
            loaded = true;
            failures = 0;
            setStoredSummaries(value);
            setStoredSummariesReady(true);
            setSummariesStale(false);
            setCoverageError('');
          }
        })
        .catch((e) => {
          // A failed first read has no held coverage. Keep it unresolved so Inbox
          // cannot mistake an empty snapshot for a successful empty source set.
          if (live && token === latest) {
            failures += 1;
            setSummariesStale(true);
            setCoverageError(String(e));
          }
        })
        .finally(() => {
          pending = false;
          if (!live) return;
          if (again) {
            again = false;
            update();
            return;
          }
          // Before coverage first loads, a failure retries soon, as the Inbox counts do; once it has
          // loaded, the held coverage stays (marked stale) until the next event or fallback read.
          const wait =
            failures > 0
              ? loaded
                ? SUMMARY_FALLBACK_MS
                : (INITIAL_COUNT_RETRY_DELAYS[failures - 1] ?? SUMMARY_FALLBACK_MS)
              : fastReads > 0
                ? SUMMARY_IMPORTING_MS
                : SUMMARY_FALLBACK_MS;
          next = window.setTimeout(update, wait);
        });
    };
    // The first hint of a burst schedules one read SUMMARY_HINT_DELAY_MS later; later hints share it.
    const changed = (): void => {
      hintTimer ??= window.setTimeout(update, SUMMARY_HINT_DELAY_MS);
    };
    update();
    // A Contact decision ('contacts') renames rows but changes no account's coverage.
    const offData = brief().onSourceDataChanged?.((change) => {
      if (change.accountId !== 'contacts') changed();
    });
    const offStatus = brief().onConnectorStatusChanged?.(changed);
    window.addEventListener(READ_STATE_CHANGED, changed);
    return () => {
      live = false;
      clear(hintTimer);
      clear(next);
      offData?.();
      offStatus?.();
      window.removeEventListener(READ_STATE_CHANGED, changed);
    };
  }, [refresh]);

  useEffect(() => {
    if (mode === 'content' || !storedSummariesReady) return;
    let live = true;
    let retry: number | undefined;
    const lane = explicitCountsRefresh.current || !countsReady ? 'foreground' : 'background';
    explicitCountsRefresh.current = false;
    const load = (attempt: number): void => {
      // Eligible and unread counts land together, so the filter's count never reads a different moment than the list's.
      void Promise.resolve()
        .then(() => {
          const reader = lane === 'background' ? brief('background') : brief();
          return Promise.all([reader.inboxAccountCounts(), reader.inboxAccountCounts({ unread: true })]);
        })
        .then(([value, unreadValue]) => {
          if (live) {
            if (retry !== undefined) window.clearTimeout(retry);
            retry = undefined;
            setCounts(new Map(value.map((row) => [row.accountId, row.count])));
            setUnreadCounts(new Map(unreadValue.map((row) => [row.accountId, row.count])));
            setCountsReady(true);
            setCountsStale(false);
            setCountsError('');
          }
        })
        .catch((e) => {
          if (!live) return;
          setCountsStale(true);
          setCountsError(String(e));
          if (!countsReady)
            retry = window.setTimeout(
              () => load(attempt + 1),
              INITIAL_COUNT_RETRY_DELAYS[attempt] ?? STEADY_COUNT_RETRY_MS,
            );
        });
    };
    load(0);
    return () => {
      live = false;
      if (retry !== undefined) window.clearTimeout(retry);
    };
  }, [mode, storedSummariesReady, refresh, sourceRevision, inboxAccounts]);

  const summaries =
    mode === 'inbox'
      ? storedSummaries.map((row) =>
          INBOX_FEED_SOURCES.includes(row.source as (typeof INBOX_FEED_SOURCES)[number])
            ? { ...row, count: counts.get(row.accountId ?? '') ?? 0 }
            : row,
        )
      : storedSummaries;
  const summariesReady = storedSummariesReady && countsReady;

  const accounts = summaries.filter((value) => value.source === source);
  // A missing URL account means the best available account, including retained data.
  // A named empty account remains selectable when the user explicitly chose it.
  const summary =
    (selectedAccount === null ? undefined : accounts.find((value) => value.accountId === selectedAccount)) ??
    accounts.find((value) => value.enabled && value.count > 0) ??
    accounts.find((value) => value.count > 0) ??
    accounts[0];
  const account = summary?.accountId ?? undefined;
  const filtered = mode === 'inbox' && unread;
  // The Unread filter is a list of its own: a toggle starts on its page 1, and Back finds each one's page.
  const listKey = JSON.stringify([source, account ?? null, ...(filtered ? ['unread'] : [])]);
  // The pager restarts on a new sidebar visit (`useListVisit`); saved
  // positions are keyed without it, so Back still finds its page.
  const key = JSON.stringify([source, account ?? null, visit, ...(filtered ? ['unread'] : [])]);
  const hidden = summary?.phase === 'cleanup-pending';
  const slot = `${historyKey}|${listKey}`;
  const saved = usePositionForVisit(savedPositions, slot);

  const read = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') => {
      const request = {
        source,
        ...(account ? { accountId: account } : {}),
        limit: LIST_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      };
      const result =
        mode === 'inbox'
          ? (lane === 'background' ? brief('background') : brief()).listInboxSource({
              ...request,
              source: source as (typeof INBOX_FEED_SOURCES)[number],
              ...(filtered ? { unread: true } : {}),
            })
          : (lane === 'background' ? brief('background') : brief()).listInspectedContent(request);
      return result.then((page) => ({ items: page.rows, nextCursor: page.nextCursor }));
    },
    [source, account, mode, filtered],
  );
  const pages = useCursorPages<InspectionItem>({
    key,
    read,
    enabled: active && summariesReady && !hidden,
    restore: saved,
  });

  const { remember } = useSavedPosition(savedPositions, slot, pages, !hidden);
  // A deletion in progress forgets where the list was.
  useEffect(() => {
    if (hidden) savedPositions.delete(slot);
  }, [hidden, slot]);

  useEffect(() => {
    setError('');
  }, [key]);

  // Stored data changed under the list (its count moved, or the account
  // announced a commit): the pager re-reads page 1 quietly and marks a later
  // page stale (`CursorPages.changed`), so the user is never moved.
  const count = filtered ? (unreadCounts.get(account ?? '') ?? 0) : summary?.count;
  const seen = useRef<{ key: string; count: number | undefined; revision: number } | null>(null);
  const changed = pages.changed;
  const refreshPage = pages.refresh;
  useEffect(() => {
    if (!summariesReady) {
      seen.current = null;
      return;
    }
    const before = seen.current;
    seen.current = { key, count, revision: sourceRevision };
    if (!before || before.key !== key || hidden) return;
    if (before.count === count && before.revision === sourceRevision) return;
    changed();
  }, [key, count, sourceRevision, hidden, summariesReady, changed]);

  const reload = useCallback((): void => {
    explicitCountsRefresh.current = true;
    setRefresh((value) => value + 1);
    refreshPage();
  }, [refreshPage]);
  useSourceDataChanged(
    useCallback(
      (change) => {
        // A Contact decision ('contacts') renames the parties rows are labelled by.
        if (
          change.accountId === account ||
          change.accountId === 'contacts' ||
          (mode === 'inbox' && inboxAccounts.split('|').includes(change.accountId ?? ''))
        )
          setSourceRevision((value) => value + 1);
      },
      [account, mode, inboxAccounts],
    ),
  );

  return {
    source,
    summaries,
    summariesReady,
    coverageReady: storedSummariesReady,
    summariesStale: summariesStale || countsStale,
    accounts,
    summary,
    account,
    key,
    pages,
    rows: hidden ? [] : pages.rows,
    total: summary && !hidden ? (count ?? null) : null,
    unreadCounts,
    loading: !hidden && (!summariesReady || !pages.loaded || pages.loading),
    ready: hidden || pages.loaded,
    rowsStale: !hidden && pages.stale,
    restoreFocusId: pages.restoredFocusId,
    error: error || pages.error || coverageError || countsError,
    setError,
    reload,
    remember,
    syncStatuses,
  };
}
