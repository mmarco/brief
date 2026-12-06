/**
 * One page of a cursor-paged list at a time (paged-list-views).
 *
 *   starts:  [null, c50, c100, c150]      one start cursor per visited page
 *   index:   3                            the page shown (0-based)
 *   rows:    that page's rows (<= LIST_PAGE_SIZE)
 *   next:    the cursor after it, or null on the last page
 *
 *   next()     reads `next`          and pushes it onto starts
 *   previous() reads starts[i - 1]   (a re-read, never a cache)
 *   refresh()  reads starts[i]       and stays on the same page
 *
 * Pages keep the lists' forward cursors: there is no offset and no jump to an
 * arbitrary page. Requests go through singleFlight, so only one is in flight
 * and a reply for a page the user has left never reaches the screen. A new
 * `key` (source, account, filter, Contact) starts again on page 1, or on the
 * position the caller hands back as `restore` for a Back navigation.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useNavigationVisitStore, useOptionalNavigationHistory } from './navigationHistoryContext.js';
import { createSingleFlight, type SingleFlight } from './singleFlight';

/** The one page size for every paged list: none renders more rows than this. */
export const LIST_PAGE_SIZE = 50;

/** `meta` rides along with the page it came with (People's filter counts); a page without one keeps the list's. */
export interface CursorPage<T, M = undefined> {
  items: T[];
  nextCursor: string | null;
  meta?: M;
}

/** Where a list is: saved with the history entry so Back returns to the same page. */
export interface PagePosition {
  starts: Array<string | null>;
  index: number;
  focusId?: string | undefined;
}

export interface CursorPagesOptions<T, M = undefined> {
  /** Changing it returns the list to page 1 (or to `restore`). */
  key: string;
  read: (cursor: string | null, lane?: 'foreground' | 'background') => Promise<CursorPage<T, M>>;
  /** False while the list cannot be read yet or must show nothing (deletion pending). */
  enabled?: boolean;
  /** Read when `key` changes or the list mounts: the page to come back to. */
  restore?: PagePosition | undefined;
  /**
   * A ready page 1 shown at once when the list opens without `restore`
   * (speed-inbox-and-unread D2); a quiet page-1 read then replaces it in
   * place. Page turns, `restore` and `changed()` never use it.
   */
  initial?: CursorPage<T, M> | undefined;
}

export interface CursorPages<T, M = undefined> {
  key: string;
  rows: T[];
  /** The shown page's `meta`, kept through a failed request. */
  meta: M | undefined;
  index: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** A page request is in flight (a quiet refresh does not count); page controls wait for it. */
  loading: boolean;
  /** The current key has shown a page (possibly empty). */
  loaded: boolean;
  error: string;
  /** Counts page turns (Next, Previous) once they land, for scroll and focus. */
  turns: number;
  /** True when the page shown came from `restore`. */
  restored: boolean;
  /** The row `restore` named, while its page is shown. */
  restoredFocusId: string | null;
  /** Stored data changed while a later page was shown: its rows are kept until `refresh`. */
  stale: boolean;
  position: PagePosition;
  next: () => void;
  previous: () => void;
  refresh: (options?: { quiet?: boolean; fromStart?: boolean }) => void;
  retry: () => void;
  /**
   * Stored data changed. Page 1 re-reads quietly; a later page keeps its rows
   * and turns `stale`, so the user is never moved. A change that arrives while
   * a page is loading is applied when that page lands, since its read may
   * predate the change.
   */
  changed: () => void;
}

interface Target {
  key: string;
  index: number;
  cursor: string | null;
  move: 'open' | 'restore' | 'turn' | 'refresh';
  lane?: 'foreground' | 'background';
}
interface Shown<T, M> {
  meta?: M | undefined;
  key: string;
  starts: Array<string | null>;
  index: number;
  rows: T[];
  nextCursor: string | null;
  loaded: boolean;
  restored: boolean;
  focusId?: string | undefined;
}

const blank = <T, M>(key: string): Shown<T, M> => ({
  key,
  starts: [null],
  index: 0,
  rows: [],
  nextCursor: null,
  loaded: false,
  restored: false,
});

export function useCursorPages<T, M = undefined>({
  key,
  read,
  enabled = true,
  restore,
  initial,
}: CursorPagesOptions<T, M>): CursorPages<T, M> {
  const [shown, setShown] = useState<Shown<T, M>>(() => blank<T, M>(key));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [turns, setTurns] = useState(0);
  const [stale, setStale] = useState(false);
  const pendingChange = useRef(false);
  const askRef = useRef<(target: Target, options?: { quiet?: boolean; again?: boolean }) => void>(() => undefined);
  const readRef = useRef(read);
  readRef.current = read;
  const keyRef = useRef(key);
  keyRef.current = key;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const last = useRef<Target | null>(null);
  const busy = useRef(false);
  const usableResult = useRef(false);
  const flight = useRef<SingleFlight | null>(null);

  // One flight per key: a new list never waits behind the old one's request,
  // whose reply the key check then drops.
  const newFlight = useCallback(
    (): SingleFlight =>
      createSingleFlight<CursorPage<T, M>>(
        (query) => {
          const target = JSON.parse(query) as Target;
          return readRef.current(target.cursor, target.lane ?? 'foreground');
        },
        (query, page) => {
          const target = JSON.parse(query) as Target;
          if (target.key !== keyRef.current) return;
          busy.current = false;
          usableResult.current = true;
          setLoading(false);
          setError('');
          setShown((old) => ({
            key: target.key,
            // Everything before the target page stays; the target page starts at its cursor.
            starts: [...(old.key === target.key ? old.starts : [null]).slice(0, target.index), target.cursor],
            index: target.index,
            rows: page.items,
            // A page without meta (a later People page) keeps the list's.
            meta: page.meta ?? (old.key === target.key ? old.meta : undefined),
            nextCursor: page.nextCursor,
            loaded: true,
            restored:
              target.move === 'restore' || (target.move === 'refresh' && old.key === target.key && old.restored),
            focusId: old.key === target.key && target.move !== 'turn' ? old.focusId : undefined,
          }));
          if (target.move === 'turn') setTurns((value) => value + 1);
          // A turn continues from cursors read before the change, so the notice
          // stays until Refresh or page 1, which reads from the top.
          if (target.move !== 'turn' || target.index === 0) setStale(false);
          if (pendingChange.current) {
            pendingChange.current = false;
            if (target.index === 0) askRef.current({ ...target, move: 'refresh' }, { quiet: true, again: true });
            else setStale(true);
          }
        },
        (query, err) => {
          const target = JSON.parse(query) as Target;
          if (target.key !== keyRef.current) return;
          busy.current = false;
          setLoading(false);
          setError(err instanceof Error ? err.message : String(err));
          // Nothing shown yet: the page is loaded as far as the view is concerned.
          setShown((old) => (old.key === target.key ? { ...old, loaded: true } : old));
        },
      ),
    [],
  );

  const ask = useCallback((target: Target, options?: { quiet?: boolean; again?: boolean }): void => {
    // A quiet refresh never replaces a page the user asked for.
    if (options?.quiet && busy.current) return;
    last.current = target;
    if (!options?.quiet) {
      busy.current = true;
      setLoading(true);
    }
    const query = JSON.stringify({
      ...target,
      lane: options?.quiet && usableResult.current ? 'background' : 'foreground',
    });
    if (options?.again) flight.current!.refresh(query);
    else flight.current!.request(query);
  }, []);
  askRef.current = ask;

  useEffect(() => {
    flight.current?.cancel();
    const single = newFlight();
    flight.current = single;
    last.current = null;
    busy.current = false;
    usableResult.current = false;
    pendingChange.current = false;
    setStale(false);
    setError('');
    if (!enabled) {
      setShown(blank<T, M>(key));
      setLoading(false);
      return;
    }
    const saved = restoreRef.current;
    const usable = saved && saved.index >= 0 && saved.index < saved.starts.length ? saved : undefined;
    // A ready page 1 draws at once; the quiet read replaces it in place, and a
    // failed one only marks the page loaded, so the rows stay.
    const seed = usable ? undefined : initialRef.current;
    if (seed) {
      usableResult.current = true;
      setShown({
        ...blank<T, M>(key),
        rows: seed.items,
        nextCursor: seed.nextCursor,
        ...(seed.meta !== undefined ? { meta: seed.meta } : {}),
        loaded: true,
      });
      ask({ key, index: 0, cursor: null, move: 'refresh' }, { quiet: true });
      return () => {
        single.cancel();
      };
    }
    setShown(
      usable
        ? {
            ...blank<T, M>(key),
            starts: usable.starts.slice(0, usable.index + 1),
            index: usable.index,
            focusId: usable.focusId,
          }
        : blank<T, M>(key),
    );
    ask(
      usable
        ? { key, index: usable.index, cursor: usable.starts[usable.index] ?? null, move: 'restore' }
        : { key, index: 0, cursor: null, move: 'open' },
    );
    return () => {
      single.cancel();
    };
  }, [key, enabled, ask, newFlight]);

  const current = shown.key === key ? shown : blank<T, M>(key);
  const next = useCallback((): void => {
    const now = shownRef.current;
    if (now.key !== keyRef.current || now.nextCursor === null) return;
    ask({ key: now.key, index: now.index + 1, cursor: now.nextCursor, move: 'turn' });
  }, [ask]);
  const previous = useCallback((): void => {
    const now = shownRef.current;
    if (now.key !== keyRef.current || now.index === 0) return;
    ask({ key: now.key, index: now.index - 1, cursor: now.starts[now.index - 1] ?? null, move: 'turn' });
  }, [ask]);
  const refresh = useCallback(
    (options?: { quiet?: boolean; fromStart?: boolean }): void => {
      const now = shownRef.current;
      if (now.key !== keyRef.current) return;
      ask(
        {
          key: now.key,
          index: options?.fromStart ? 0 : now.index,
          cursor: options?.fromStart ? null : (now.starts[now.index] ?? null),
          move: 'refresh',
        },
        { ...options, again: true },
      );
    },
    [ask],
  );
  const retry = useCallback((): void => {
    if (last.current && last.current.key === keyRef.current) ask(last.current, { again: true });
  }, [ask]);
  const changed = useCallback((): void => {
    const now = shownRef.current;
    if (now.key !== keyRef.current) return;
    if (busy.current || !now.loaded) {
      pendingChange.current = true;
      return;
    }
    if (now.index === 0) refresh({ quiet: true });
    else setStale(true);
  }, [refresh]);

  return {
    key,
    rows: current.rows,
    meta: current.meta,
    index: current.index,
    hasPrevious: current.index > 0,
    hasNext: current.nextCursor !== null,
    loading,
    loaded: current.loaded,
    error: shown.key === key ? error : '',
    turns,
    restored: current.restored,
    restoredFocusId: current.restored ? (current.focusId ?? null) : null,
    stale: shown.key === key && stale,
    position: { starts: current.starts.slice(0, current.index + 1), index: current.index },
    next,
    previous,
    refresh,
    retry,
    changed,
  };
}

/** Page positions per history entry, bounded: Back to an entry returns to its page. */
export interface PositionStore {
  get: (slot: string) => PagePosition | undefined;
  save: (slot: string, position: PagePosition) => void;
  delete: (slot: string) => void;
}
export function createPositionStore(limit = 8): PositionStore {
  const saved = new Map<string, PagePosition>();
  return {
    get: (slot) => saved.get(slot),
    save: (slot, position) => {
      saved.delete(slot);
      saved.set(slot, position);
      if (saved.size > limit) saved.delete(saved.keys().next().value!);
    },
    delete: (slot) => {
      saved.delete(slot);
    },
  };
}

/** A visit keeps cursors and a row ID after the ordinary bounded position cache expires. */
export function usePositionForVisit(store: PositionStore, slot: string): PagePosition | undefined {
  const visitId = useOptionalNavigationHistory()?.visitId;
  const visits = useNavigationVisitStore();
  return store.get(slot) ?? (visitId ? visits.get<PagePosition>(visitId, `cursor:${slot}`) : undefined);
}

/**
 * Keep `slot`'s position in `store` while its page is shown, with the row the
 * user opened (`remember`), so Back focuses that row on the same page.
 */
export function useSavedPosition<T, M>(
  store: PositionStore,
  slot: string,
  pages: CursorPages<T, M>,
  active = true,
): { remember: (id: string) => void } {
  const visitId = useOptionalNavigationHistory()?.visitId;
  const visits = useNavigationVisitStore();
  const save = useCallback(
    (position: PagePosition): void => {
      store.save(slot, position);
      if (visitId) visits.set(visitId, `cursor:${slot}`, position);
    },
    [store, slot, visitId, visits],
  );
  const focusId = useRef<string | undefined>(undefined);
  const focusSlot = useRef('');
  const focusList = useRef('');
  // A new history entry of the same list (a card or record opened by URL)
  // keeps the row just opened, so Back to that entry focuses it too.
  if (focusSlot.current !== slot) {
    const carried = focusList.current === pages.key ? focusId.current : undefined;
    focusSlot.current = slot;
    focusList.current = pages.key;
    focusId.current =
      (store.get(slot) ?? (visitId ? visits.get<PagePosition>(visitId, `cursor:${slot}`) : undefined))?.focusId ??
      carried;
  }
  const { starts, index } = pages.position;
  const startsKey = JSON.stringify(starts);
  useEffect(() => {
    if (!pages.loaded || !active) return;
    save({ starts: JSON.parse(startsKey) as Array<string | null>, index, focusId: focusId.current });
  }, [save, startsKey, index, pages.loaded, active]);
  const position = useRef(pages.position);
  position.current = pages.position;
  const remember = useCallback(
    (id: string): void => {
      focusId.current = id;
      save({ ...position.current, focusId: id });
    },
    [save],
  );
  return { remember };
}

/**
 * The history entry of the latest sidebar visit to this list (links carry
 * `state: { listVisit: true }`). A pager keyed by it starts on page 1 when the
 * user clicks the list's sidebar item again, even while already on it; the
 * list's own URL changes (a source, an opened record) keep the visit.
 */
export function useListVisit(): string {
  const location = useLocation();
  const history = useOptionalNavigationHistory();
  const visit = useRef(location.key);
  if ((location.state as { listVisit?: boolean } | null)?.listVisit && visit.current !== location.key)
    visit.current = location.key;
  return history?.visitId ?? visit.current;
}
