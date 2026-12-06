/**
 * A Contact's conversation (redesign-contact-page, D105): the newest page of
 * its history first, then "Load older" adds the next page above what is
 * shown, never replacing it. One request is in flight at a time; a reply for a
 * Contact, filter or decision the user has left is dropped. A source change
 * re-reads from the newest record down to the oldest one shown: newer records
 * join at the bottom, and a record no longer stored stays where it was, marked
 * gone.
 *
 * Back restores as many pages as were loaded through a ConversationPositions store
 * keyed by history entry; a fresh visit, another Contact, a filter change or a
 * Contact decision starts again at the newest page.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContactInteraction, ContactInteractionPage } from '../../../shared/web/types.js';
import { useNavigationVisitStore } from './navigationHistoryContext.js';

export const CONVERSATION_PAGE_SIZE = 50;
export type ConversationRow = ContactInteraction & { gone?: true };

/** A conversation to restore: its filter, how many pages were loaded, and the opened record with its offset from the top. */
export interface ConversationPosition {
  filter: string;
  cursors: Array<string | null>;
  focusId?: string | undefined;
  offset?: number | undefined;
}
export interface ConversationPositions {
  get(slot: string): ConversationPosition | undefined;
  set(slot: string, position: ConversationPosition): void;
}
/** Positions for the last `limit` history entries, as the paged lists keep theirs. */
export function createConversationPositions(limit = 8): ConversationPositions {
  const saved = new Map<string, ConversationPosition>();
  return {
    get: (slot) => saved.get(slot),
    set(slot, position) {
      saved.delete(slot);
      saved.set(slot, position);
      while (saved.size > limit) saved.delete(saved.keys().next().value!);
    },
  };
}

export interface ConversationPages {
  /** Newest first, as the history lists them. */
  rows: ConversationRow[];
  cursors: Array<string | null>;
  loaded: boolean;
  error: string | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  olderError: string | null;
  /** Records added at the bottom by the last refresh. */
  added: number;
  loadOlder(): void;
  retry(): void;
  refresh(lane?: 'foreground' | 'background'): void;
}

type Read = (cursor: string | null, lane?: 'foreground' | 'background') => Promise<ContactInteractionPage>;
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const order = (a: ConversationRow, b: ConversationRow): number =>
  (b.timestamp ?? -1) - (a.timestamp ?? -1) || (a.recordId < b.recordId ? 1 : a.recordId > b.recordId ? -1 : 0);

export function useConversationPages({
  key,
  read,
  enabled,
  restore,
  visitId,
}: {
  key: string;
  read: Read;
  enabled: boolean;
  restore?: Array<string | null> | undefined;
  visitId?: string | undefined;
}): ConversationPages {
  const visits = useNavigationVisitStore();
  const [state, setState] = useState<Omit<ConversationPages, 'loadOlder' | 'retry' | 'refresh'>>({
    rows: [],
    cursors: [],
    loaded: false,
    error: null,
    hasOlder: false,
    loadingOlder: false,
    olderError: null,
    added: 0,
  });
  const current = useRef({ key, visitId, generation: 0 });
  const busy = useRef(false);
  const queuedRefresh = useRef<'foreground' | 'background' | null>(null);
  const next = useRef<string | null>(null);
  const cursors = useRef<Array<string | null>>([]);
  const rowsRef = useRef<ConversationRow[]>([]);
  const readRef = useRef(read);
  readRef.current = read;
  const restoreRef = useRef(restore);
  restoreRef.current =
    restore ?? (visitId ? visits.get<Array<string | null>>(visitId, `conversation:${key}`) : undefined);

  const run = useCallback(async (work: (live: () => boolean) => Promise<void>): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    const token = { ...current.current };
    const live = () =>
      current.current.key === token.key &&
      current.current.visitId === token.visitId &&
      current.current.generation === token.generation;
    try {
      await work(live);
    } finally {
      if (live()) busy.current = false;
      // A source change that arrived mid-request runs once it settles.
      if (live() && queuedRefresh.current) {
        const lane = queuedRefresh.current;
        queuedRefresh.current = null;
        void refreshNow(cursors.current.length ? lane : 'foreground');
      }
    }
  }, []);

  /**
   * Reads from the newest record forward, following each page's own cursor, for
   * at least `pageCount` pages and on until the rows reach `oldest`. Saved
   * cursors are never reused: newer records shift every page boundary, and a
   * stale cursor would skip the records between the old and new boundaries.
   */
  const readThrough = async (
    pageCount: number,
    oldest: ConversationRow | undefined,
    live: () => boolean,
    lane: 'foreground' | 'background' = 'foreground',
  ): Promise<{ rows: ConversationRow[]; after: string | null; used: Array<string | null> } | null> => {
    const rows: ConversationRow[] = [];
    const used: Array<string | null> = [];
    let cursor: string | null = null;
    do {
      const page: ContactInteractionPage = await readRef.current(cursor, lane);
      if (!live()) return null;
      used.push(cursor);
      rows.push(...page.items);
      cursor = page.nextCursor;
    } while (
      cursor !== null &&
      (used.length < pageCount ||
        (oldest !== undefined && rows.length > 0 && order(rows[rows.length - 1]!, oldest) < 0))
    );
    return { rows, after: cursor, used };
  };

  const start = useCallback(() => {
    void run(async (live) => {
      try {
        const pages = await readThrough(Math.max(1, restoreRef.current?.length ?? 1), undefined, live);
        if (!pages) return;
        cursors.current = pages.used;
        next.current = pages.after;
        rowsRef.current = pages.rows;
        setState({
          rows: pages.rows,
          cursors: [...pages.used],
          loaded: true,
          error: null,
          hasOlder: pages.after !== null,
          loadingOlder: false,
          olderError: null,
          added: 0,
        });
      } catch (error) {
        if (live()) setState((s) => ({ ...s, loaded: true, error: message(error) }));
      }
    });
  }, [run]);

  const refreshNow = async (lane: 'foreground' | 'background' = 'foreground'): Promise<void> => {
    await run(async (live) => {
      try {
        const before = rowsRef.current;
        const newest = before.find((r) => !r.gone);
        const oldest = [...before].reverse().find((r) => !r.gone);
        // Read down to the oldest record shown, so every shown record is either
        // read again or truly gone.
        const pages = await readThrough(Math.max(1, cursors.current.length), oldest, live, lane);
        if (!pages) return;
        const fresh = new Set(pages.rows.map((r) => r.recordId));
        const gone = before.filter((r) => !fresh.has(r.recordId)).map((r) => ({ ...r, gone: true as const }));
        const shown = new Set(before.map((r) => r.recordId));
        const rows = [...pages.rows, ...gone].sort(order);
        const added = pages.rows.filter((r) => !shown.has(r.recordId) && (!newest || order(r, newest) < 0)).length;
        cursors.current = pages.used;
        next.current = pages.after;
        rowsRef.current = rows;
        setState((s) => ({ ...s, rows, cursors: [...pages.used], hasOlder: pages.after !== null, added, error: null }));
      } catch {
        /* A failed refresh keeps what is shown; the next change retries. */
      }
    });
  };

  useEffect(() => {
    current.current = { key, visitId, generation: current.current.generation + 1 };
    busy.current = false;
    queuedRefresh.current = null;
    next.current = null;
    cursors.current = [];
    rowsRef.current = [];
    setState({
      rows: [],
      cursors: [],
      loaded: false,
      error: null,
      hasOlder: false,
      loadingOlder: false,
      olderError: null,
      added: 0,
    });
    if (enabled) start();
  }, [key, enabled, start, visitId]);

  const cursorKey = JSON.stringify(state.cursors);
  useEffect(() => {
    if (
      !visitId ||
      !state.loaded ||
      !state.cursors.length ||
      current.current.visitId !== visitId ||
      cursors.current.length !== state.cursors.length
    )
      return;
    visits.set(visitId, `conversation:${key}`, JSON.parse(cursorKey) as Array<string | null>);
  }, [visitId, key, visits, state.loaded, cursorKey]);

  const loadOlder = useCallback(() => {
    const cursor = next.current;
    if (!cursor || busy.current) return;
    setState((s) => ({ ...s, loadingOlder: true, olderError: null }));
    void run(async (live) => {
      try {
        const page = await readRef.current(cursor);
        if (!live()) return;
        const shown = new Set(rowsRef.current.map((r) => r.recordId));
        const rows = [...rowsRef.current, ...page.items.filter((r) => !shown.has(r.recordId))];
        cursors.current = [...cursors.current, cursor];
        next.current = page.nextCursor;
        rowsRef.current = rows;
        setState((s) => ({
          ...s,
          rows,
          cursors: [...cursors.current],
          hasOlder: page.nextCursor !== null,
          loadingOlder: false,
          added: 0,
        }));
      } catch (error) {
        if (live()) setState((s) => ({ ...s, loadingOlder: false, olderError: message(error) }));
      }
    });
  }, [run]);

  const retry = useCallback(() => {
    if (!cursors.current.length) {
      busy.current = false;
      setState((s) => ({ ...s, loaded: false, error: null }));
      start();
    } else loadOlder();
  }, [start, loadOlder]);

  const refresh = useCallback((lane: 'foreground' | 'background' = 'foreground') => {
    if (!cursors.current.length) {
      if (busy.current) queuedRefresh.current = queuedRefresh.current === 'foreground' ? 'foreground' : lane;
      return;
    }
    if (busy.current) {
      queuedRefresh.current = queuedRefresh.current === 'foreground' ? 'foreground' : lane;
      return;
    }
    void refreshNow(lane);
    // refreshNow reads refs only, so the first render's copy stays correct.
  }, []);

  return { ...state, loadOlder, retry, refresh };
}
