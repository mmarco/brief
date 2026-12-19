/**
 * The first view of Inbox and Inbox Unread under the saved Inbox source choice,
 * kept in the window's memory so a sidebar click draws at once
 * (speed-inbox-and-unread D2, consolidate-inbox-filters, warm-prioritized-inbox-open):
 * page 1 of Standard and of Needs your attention with their counts. Never in browser
 * storage. A list on screen holds its key: the warmer then neither
 * reads nor writes it, and the list writes its own page 1 back. A change
 * announced as an account removal drops the pages holding that account; an
 * ordinary change keeps them until the refill replaces them
 * (memoize-unchanged-inbox-reads D6). A count cannot name its accounts, so any
 * removal drops every count (warm-prioritized-inbox-open D6).
 */
import { inboxReadBounds } from '../../../shared/web/inboxDateRange';
import { useCallback, useEffect, useRef } from 'react';
import { brief } from './brief.js';
import type { CursorPage } from './useCursorPages';
import { useSourceDataChanged } from './useSourceDataChanged';
import { READ_STATE_CHANGED } from './useInboxFilterCounts';
import {
  INBOX_PAGE_SIZE,
  inboxChoiceScope,
  type InboxConversationPage,
  type InboxConversationScope,
  type InboxSourceChoice,
  type InboxSort,
} from '../../../shared/web/inboxConversations';
import type { InboxDateBounds } from '../../../shared/web/inboxDateRange';

export const WARM_FIRST_DELAY_MS = 1000,
  WARM_DEBOUNCE_MS = 1000,
  // Main announces changes up to every 150 ms while an import runs: a pending fill runs
  // no later than this after the first trigger of its burst, the launch fill included.
  WARM_MAX_WAIT_MS = 3000;
/** Dispatched on the window when prepared reads must run again: a Disconnect ended, or a round was discarded. */
const WARM_RESUMED = 'brief:warm-pages-resumed';
interface Entry {
  page: CursorPage<unknown, unknown>;
  accounts: ReadonlySet<string>;
}
const entries = new Map<string, Entry>(),
  // Apart from the pages: a count is read with limit 1, and must never open a section as a 1-row page (D2).
  counts = new Map<string, InboxConversationPage>(),
  holds = new Map<string, number>(),
  // A warm read's reply is stored only if nothing moved since it started: a
  // key's epoch moves when a list takes it or writes it, and every key's when
  // an account is dropped, since a reply in flight may hold that account.
  epochs = new Map<string, number>();
// The pages the warmer keeps fresh. Only these open from memory: any other page would age unseen (paged-lists).
let preparedPages: ReadonlySet<string> = new Set<string>(),
  accountEpoch = 0,
  // Disconnects in progress (pause); while any runs the warmer neither reads nor stores.
  pauses = 0,
  shown: ReadonlySet<string> | undefined;
const bump = (key: string): void => void epochs.set(key, (epochs.get(key) ?? 0) + 1);
/** The fields that tell one list from another; a warm page or count is shown only for its exact list. */
const listFields = (scope: InboxConversationScope): unknown[] => [
  scope.group ?? null,
  scope.source ?? null,
  scope.accountId ?? null,
  scope.mode ?? 'standard',
  scope.bucket ?? null,
  !!scope.unread,
  // A page 1 belongs to its order (harmonize-inbox-view-controls D4); the warmer's reads are Newest first.
  scope.sort ?? 'newest',
  // A People page 1 is that Contact's (D5); the warmer reads no filter.
  scope.contactId ?? null,
  scope.favorites === true,
  // An Attachments page 1 holds only conversations with a file (D6); the warmer reads no filter.
  scope.attachments === true,
  inboxReadBounds(Date.now()),
  scope.dateBounds?.from ?? null,
  scope.dateBounds?.before ?? null,
  scope.priorityWindow ?? null,
];
/** One key per exact request: the source choice (`group`, `source`, `accountId`) is part of it. */
export function inboxWarmKey(scope: InboxConversationScope): string {
  return JSON.stringify(['inbox', ...listFields(scope), INBOX_PAGE_SIZE]);
}
/** The key of a list's prepared counts, which belong to the list and not to a page size. */
export function inboxWarmCountKey(scope: InboxConversationScope): string {
  return JSON.stringify(['inbox-count', ...listFields(scope)]);
}
export const warmPages = {
  get<T, M>(key: string): CursorPage<T, M> | undefined {
    return entries.get(key)?.page as CursorPage<T, M> | undefined;
  },
  set<T, M>(key: string, page: CursorPage<T, M>, accountIds: Iterable<string>): void {
    bump(key);
    entries.set(key, { page: page as CursorPage<unknown, unknown>, accounts: new Set(accountIds) });
  },
  prepare(keys: Iterable<string>): void {
    preparedPages = new Set(keys);
  },
  isPrepared: (key: string): boolean => preparedPages.has(key),
  getCounts: (key: string): InboxConversationPage | undefined => counts.get(key),
  setCounts(key: string, page: InboxConversationPage): void {
    counts.set(key, page);
  },
  dropAccounts(accountIds: Iterable<string>): void {
    const gone = new Set(accountIds);
    accountEpoch += 1;
    counts.clear();
    for (const [key, entry] of entries)
      if (
        (entry.page.meta && (entry.page.meta as InboxConversationPage).priorityGroups) ||
        [...entry.accounts].some((id) => gone.has(id))
      )
        entries.delete(key);
  },
  /**
   * A Disconnect accepted in Settings: main announces the removal only later,
   * so every page goes now and any read in flight is discarded. Holds stay.
   */
  dropAll(): void {
    accountEpoch += 1;
    entries.clear();
    counts.clear();
  },
  /**
   * Drops every page and stops the warmer until the returned resume runs, so
   * nothing read while main removes an account is kept. Pauses nest; resume
   * counts once and moves the epoch again, so a read that started before it
   * and answers after it is discarded too. The last resume asks the warmer for
   * a fill, so one skipped during the pause is not lost.
   */
  pause(): () => void {
    pauses += 1;
    warmPages.dropAll();
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      pauses -= 1;
      accountEpoch += 1;
      if (pauses === 0) window.dispatchEvent(new Event(WARM_RESUMED));
    };
  },
  isPaused: (): boolean => pauses > 0,
  keepOnly(accountIds: ReadonlySet<string>): void {
    // Coverage re-reads often; only a removal (or the first set seen) can make a reply in flight stale.
    const lost = !!shown && [...shown].some((id) => !accountIds.has(id));
    const discarded = !shown || lost;
    if (discarded) accountEpoch += 1;
    if (lost) counts.clear();
    shown = new Set(accountIds);
    for (const [key, entry] of entries)
      if (
        (lost && (entry.page.meta as InboxConversationPage | undefined)?.priorityGroups) ||
        [...entry.accounts].some((id) => !accountIds.has(id))
      )
        entries.delete(key);
    // Replies in flight are now refused, and no change notice may follow to read them again.
    if (discarded) window.dispatchEvent(new Event(WARM_RESUMED));
  },
  /** What a warm read captures when it starts; its reply is stored only while this is unchanged. */
  stamp: (key: string): string => `${accountEpoch}:${epochs.get(key) ?? 0}`,
  hold(key: string): () => void {
    bump(key);
    holds.set(key, (holds.get(key) ?? 0) + 1);
    return () => {
      const left = (holds.get(key) ?? 1) - 1;
      if (left > 0) holds.set(key, left);
      else holds.delete(key);
    };
  },
  isHeld: (key: string): boolean => holds.has(key),
  /**
   * Keeps only these Inbox pages and the ones a list on screen holds (consolidate-inbox-filters: page 1 of two
   * lists). A dropped page no longer refreshes, so it never opens stale later; a read in flight is discarded too.
   */
  keepInbox(keys: ReadonlySet<string>): void {
    accountEpoch += 1;
    counts.clear();
    for (const key of entries.keys())
      if (key.startsWith('["inbox"') && !keys.has(key) && !holds.has(key)) entries.delete(key);
  },
  clear(): void {
    preparedPages = new Set();
    entries.clear();
    counts.clear();
    holds.clear();
    epochs.clear();
    accountEpoch = 0;
    pauses = 0;
    shown = undefined;
  },
};
interface WarmSelection {
  choice: InboxSourceChoice;
  loaded: boolean;
  dateBounds?: InboxDateBounds;
  prioritizedBounds?: InboxDateBounds;
  standardSort?: InboxSort;
  prioritizedSort?: InboxSort;
}

/** Prepare exactly the pages that a return to the selected mode can display. */
function warmScopes(input: WarmSelection): InboxConversationScope[] {
  const source = inboxChoiceScope(input.choice);
  return (['prioritized', 'standard'] as const).flatMap((mode) => {
    const prioritized = mode === 'prioritized';
    const dateBounds = prioritized ? input.prioritizedBounds : input.dateBounds;
    const sort = prioritized ? (input.prioritizedSort ?? 'newest') : (input.standardSort ?? 'newest');
    return [false, true].flatMap((unread): InboxConversationScope[] => {
      const base: InboxConversationScope = {
        ...source,
        mode,
        unread,
        sort: unread && sort === 'unread' ? 'newest' : sort,
        ...(dateBounds ? { dateBounds } : {}),
      };
      return prioritized
        ? [
            { ...base, bucket: 'attention', priorityWindow: 'first' },
            { ...base, bucket: 'caught-up' },
            { ...base, bucket: 'muted' },
          ]
        : [base];
    });
  });
}
async function warm(scope: InboxConversationScope): Promise<void> {
  const key = inboxWarmKey(scope);
  if (warmPages.isHeld(key) || warmPages.isPaused()) return;
  const stamp = warmPages.stamp(key);
  const countsOnly = scope.bucket === 'caught-up' || scope.bucket === 'muted';
  const page = await brief('background').listInboxConversations({
    ...scope,
    ...(countsOnly ? { countsOnly: true as const } : {}),
    limit: countsOnly ? 1 : INBOX_PAGE_SIZE,
  });
  if (warmPages.isHeld(key) || warmPages.isPaused() || warmPages.stamp(key) !== stamp) return;
  warmPages.setCounts(inboxWarmCountKey(scope), page);
  if (countsOnly) return;
  warmPages.set(
    key,
    { items: page.rows, nextCursor: page.nextCursor, meta: page },
    page.rows.map((row) => row.conversation.accountId),
  );
}
/**
 * Keeps the first view of Inbox All and Unread warm for the saved source choice. Until
 * `loaded` (the saved choice's first read answered) nothing is read, so a
 * saved choice never has an All sources page prepared first.
 */
export function useWarmPages(input: WarmSelection): void {
  const choiceRef = useRef(input);
  choiceRef.current = input;
  const timer = useRef<number | undefined>(undefined),
    // When the pending fill's burst began; undefined while no fill is pending.
    burstStart = useRef<number | undefined>(undefined),
    // One round at a time (D3): a trigger during a round asks for 1 more when it ends.
    round = useRef({ running: false, again: false, mounted: true });
  const fill = useCallback(function run(): void {
    burstStart.current = undefined;
    if (round.current.running) {
      round.current.again = true;
      return;
    }
    if (!choiceRef.current.loaded) return;
    round.current.running = true;
    // A failed read leaves its list to load as before, and the rest of the round stands.
    void Promise.allSettled(warmScopes(choiceRef.current).map(warm)).then(() => {
      const again = round.current.again && round.current.mounted;
      round.current.running = false;
      round.current.again = false;
      if (again) run();
    });
  }, []);
  const schedule = useCallback(
    (delay = WARM_DEBOUNCE_MS): void => {
      const now = Date.now();
      burstStart.current ??= now;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(fill, Math.min(delay, burstStart.current + WARM_MAX_WAIT_MS - now));
    },
    [fill],
  );
  useEffect(() => {
    round.current.mounted = true;
    schedule(WARM_FIRST_DELAY_MS);
    const again = (): void => schedule();
    const offLocal = brief().onInboxLocalChanged?.((change) => {
      if (change.kind === 'priorities') {
        for (const scope of warmScopes(choiceRef.current).filter((scope) => scope.mode === 'prioritized')) {
          const key = inboxWarmKey(scope);
          bump(key);
          entries.delete(key);
          counts.delete(inboxWarmCountKey(scope));
        }
      }
      again();
    });
    window.addEventListener(READ_STATE_CHANGED, again);
    window.addEventListener('focus', again);
    window.addEventListener(WARM_RESUMED, again);
    return () => {
      offLocal?.();
      round.current.mounted = false;
      window.clearTimeout(timer.current);
      burstStart.current = undefined;
      window.removeEventListener(READ_STATE_CHANGED, again);
      window.removeEventListener('focus', again);
      window.removeEventListener(WARM_RESUMED, again);
    };
  }, [schedule]);
  useSourceDataChanged(
    useCallback(
      (change) => {
        // Only retention's removals drop pages (D6); an ordinary change keeps the page until the refill replaces it.
        if (change.removal) warmPages.dropAccounts([change.accountId]);
        schedule();
      },
      [schedule],
    ),
  );
  // A new choice (or the saved one arriving) drops the previous choice's pages and re-warms under its own keys.
  const choiceKey = input.loaded ? JSON.stringify(warmScopes(input).map(inboxWarmKey)) : null;
  const first = useRef(true);
  useEffect(() => {
    const keys = choiceRef.current.loaded ? new Set(warmScopes(choiceRef.current).map(inboxWarmKey)) : null;
    if (keys)
      warmPages.prepare(
        warmScopes(choiceRef.current)
          .filter((s) => s.bucket !== 'caught-up' && s.bucket !== 'muted')
          .map(inboxWarmKey),
      );
    if (first.current) {
      first.current = false;
      return;
    }
    if (keys) warmPages.keepInbox(keys);
    schedule();
  }, [choiceKey, schedule]);
}
