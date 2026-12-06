import { useCallback, useEffect, useRef, useState } from 'react';
import { useSourceDataChanged } from './useSourceDataChanged';
import { useNavigationVisitStore, useOptionalNavigationHistory } from './navigationHistoryContext.js';
import { freshInboxRead } from '../hooks/useInboxConversationPages';
import { INBOX_PAGE_SIZE } from '../../../shared/web/inboxConversations';
export interface InboxWindowPage<T, M> {
  items: T[];
  olderCursor: string | null;
  newerCursor: string | null;
  total: number;
  meta: M;
}
export interface InboxWindowQuery {
  cursor?: string;
  direction?: 'older' | 'newer';
  ids?: string[];
}
interface Saved {
  owner: string;
  accountId: string;
  visitId?: string | undefined;
  page: InboxWindowPage<{ id: string }, unknown>;
  firstIndex: number;
  anchor: string | null;
  offset: number;
  expanded: string[];
}
interface VisitWindow {
  accountId: string;
  ids: string[];
  olderCursor: string | null;
  newerCursor: string | null;
  firstIndex: number;
  anchor: string | null;
  offset: number;
  expanded: string[];
}
const sessions = new Map<string, Saved>();
export function purgeRemovedInboxAccounts(held: ReadonlySet<string>): void {
  for (const [key, value] of sessions) if (!held.has(value.accountId)) sessions.delete(key);
}
export function clearInboxWindows(): void {
  sessions.clear();
}
export function mergeInboxItems<T extends { id: string }>(older: T[], newer: T[]): T[] {
  const map = new Map(older.map((item) => [item.id, item]));
  for (const item of newer) map.set(item.id, item);
  return [...map.values()];
}
/** Loaded history is a continuous exception to page replacement. Every read/revalidation still contains at most `INBOX_PAGE_SIZE` records. */
export function useInboxWindow<T extends { id: string }, M>(
  key: string,
  read: (query: InboxWindowQuery, lane?: 'foreground' | 'background') => Promise<InboxWindowPage<T, M>>,
  accountId: string,
  mergeMeta?: (old: M, next: M) => M,
  owner = key,
  suppliedVisitId?: string,
) {
  const visits = useNavigationVisitStore();
  const navigation = useOptionalNavigationHistory();
  const visitId = suppliedVisitId ?? navigation?.visitId;
  const [state, setState] = useState<{
    key: string;
    page: InboxWindowPage<T, M> | null;
    firstIndex: number;
    restored: boolean;
    loading: boolean;
    busy: boolean;
    error: string;
    changed: boolean;
  }>({
    key: '',
    page: null,
    firstIndex: 1000000,
    restored: false,
    loading: true,
    busy: false,
    error: '',
    changed: false,
  });
  const [expanded, setExpanded] = useState<string[]>(() => sessions.get(key)?.expanded ?? []);
  const merger = useRef(mergeMeta);
  merger.current = mergeMeta;
  const current = useRef(key),
    currentVisit = useRef(visitId),
    epoch = useRef(0),
    request = useRef(0),
    inFlight = useRef<number | null>(null),
    pendingRevalidation = useRef(false),
    loadedVisit = useRef<string | undefined>(undefined),
    latest = useRef(state),
    readRef = useRef(read),
    anchor = useRef<{ id: string | null; offset: number }>({ id: null, offset: 0 });
  current.current = key;
  currentVisit.current = visitId;
  latest.current = state;
  readRef.current = read;
  const put = useCallback(
    (change: (previous: typeof state) => typeof state) =>
      setState((previous) => {
        const next = change(previous);
        if (next.key !== current.current) return previous;
        return next;
      }),
    [],
  );
  const valid = (e: number, t: number) =>
    current.current === key && currentVisit.current === visitId && epoch.current === e && request.current === t;
  const fresh = useCallback(async () => {
    anchor.current = { id: null, offset: 0 };
    const e = epoch.current,
      t = ++request.current;
    inFlight.current = t;
    put((prev) => ({ ...prev, busy: true, error: '' }));
    try {
      const page = await freshInboxRead(() => readRef.current({}));
      if (valid(e, t)) {
        loadedVisit.current = visitId;
        put(() => ({
          key,
          page,
          firstIndex: 1000000,
          restored: false,
          loading: false,
          busy: false,
          error: '',
          changed: false,
        }));
      }
    } catch {
      if (valid(e, t)) {
        sessions.delete(key);
        put((prev) => ({
          ...prev,
          key,
          page: null,
          loading: false,
          busy: false,
          error: 'This conversation is unavailable. Retry or review its source in Settings.',
        }));
      }
    } finally {
      if (inFlight.current === t) inFlight.current = null;
    }
  }, [key, put, visitId]);
  const revalidate = useCallback(
    async (cached: Saved, lane: 'foreground' | 'background' = 'background') => {
      const e = epoch.current,
        t = ++request.current;
      inFlight.current = t;
      put((prev) => ({ ...prev, busy: true }));
      try {
        let items: T[] = [],
          meta: M | undefined;
        for (let i = 0; i < cached.page.items.length; i += INBOX_PAGE_SIZE) {
          const page = await freshInboxRead(() =>
            readRef.current({ ids: cached.page.items.slice(i, i + INBOX_PAGE_SIZE).map((item) => item.id) }, lane),
          );
          if (!valid(e, t)) return;
          items.push(...page.items);
          meta = meta && merger.current ? merger.current(meta, page.meta) : page.meta;
        }
        const verified = new Map(items.map((item) => [item.id, item]));
        items = cached.page.items.flatMap((item) => {
          const held = verified.get(item.id);
          return held ? [held] : [];
        });
        const freshPage = await freshInboxRead(() => readRef.current({}, lane));
        if (!valid(e, t)) return;
        loadedVisit.current = visitId;
        // Keep the held reading window in place. Arrivals are announced until explicitly loaded.
        put(() => ({
          key,
          page: {
            ...cached.page,
            items,
            total: freshPage.total,
            meta: meta && merger.current ? merger.current(meta, freshPage.meta) : (meta ?? freshPage.meta),
          } as InboxWindowPage<T, M>,
          firstIndex: cached.firstIndex,
          restored: latest.current.key === key ? latest.current.restored : true,
          loading: false,
          busy: false,
          error: '',
          changed: freshPage.total !== cached.page.total || items.length !== cached.page.items.length,
        }));
      } catch (error) {
        if (valid(e, t)) {
          const unavailable = /inbox-target-missing|source-(?:account|record)|invalid-inbox/.test(String(error));
          if (unavailable) sessions.delete(key);
          put((prev) => ({
            ...prev,
            page: unavailable ? null : prev.page,
            loading: false,
            busy: false,
            error: unavailable
              ? 'Stored messages or the selected target are unavailable. Retry.'
              : `Could not verify this history. ${prev.page ? 'Last verified messages remain shown. ' : ''}Retry.`,
          }));
        }
      } finally {
        if (inFlight.current === t) inFlight.current = null;
      }
    },
    [key, put, visitId],
  );
  const restoreVisit = useCallback(
    async (saved: VisitWindow): Promise<void> => {
      const e = epoch.current,
        t = ++request.current;
      inFlight.current = t;
      put((prev) => ({ ...prev, busy: true, error: '' }));
      try {
        const verified = new Map<string, T>();
        let selectedMeta: M | undefined;
        for (let i = 0; i < saved.ids.length; i += INBOX_PAGE_SIZE) {
          const page = await freshInboxRead(() => readRef.current({ ids: saved.ids.slice(i, i + INBOX_PAGE_SIZE) }));
          if (!valid(e, t)) return;
          for (const item of page.items) verified.set(item.id, item);
          selectedMeta =
            selectedMeta !== undefined && merger.current ? merger.current(selectedMeta, page.meta) : page.meta;
        }
        const newest = await freshInboxRead(() => readRef.current({}));
        if (!valid(e, t)) return;
        loadedVisit.current = visitId;
        const items = saved.ids.flatMap((id) => {
          const item = verified.get(id);
          return item ? [item] : [];
        });
        put(() => ({
          key,
          page: {
            ...newest,
            items,
            olderCursor: saved.olderCursor,
            newerCursor: saved.newerCursor,
            meta:
              selectedMeta !== undefined && merger.current
                ? merger.current(selectedMeta, newest.meta)
                : (selectedMeta ?? newest.meta),
          },
          firstIndex: saved.firstIndex,
          restored: true,
          loading: false,
          busy: false,
          error: '',
          changed: items.length !== saved.ids.length,
        }));
      } catch (error) {
        if (!valid(e, t)) return;
        const unavailable = /inbox-target-missing|source-(?:account|record)|invalid-inbox/.test(String(error));
        if (unavailable && visitId) visits.update<VisitWindow>(visitId, `inbox-window:${key}`, () => undefined);
        put((prev) => ({
          ...prev,
          key,
          page: null,
          loading: false,
          busy: false,
          error: unavailable
            ? 'Stored messages or the selected target are unavailable. Retry.'
            : 'Could not verify this history. Retry.',
        }));
      } finally {
        if (inFlight.current === t) inFlight.current = null;
      }
    },
    [key, put, visitId, visits],
  );
  useEffect(() => {
    ++epoch.current;
    ++request.current;
    inFlight.current = null;
    pendingRevalidation.current = false;
    loadedVisit.current = undefined;
    const held = sessions.get(key);
    const cached = held && (!visitId || held.visitId === visitId) ? held : undefined;
    const saved = visitId ? visits.get<VisitWindow>(visitId, `inbox-window:${key}`) : undefined;
    const visitWindow = saved?.accountId === accountId ? saved : undefined;
    setExpanded(cached?.expanded ?? visitWindow?.expanded ?? []);
    anchor.current = {
      id: cached?.anchor ?? visitWindow?.anchor ?? null,
      offset: cached?.offset ?? visitWindow?.offset ?? 0,
    };
    setState({
      key,
      page: null,
      firstIndex: cached?.firstIndex ?? visitWindow?.firstIndex ?? 1000000,
      restored: !!cached || !!visitWindow,
      loading: true,
      busy: false,
      error: '',
      changed: false,
    });
    if (cached) void revalidate(cached, 'foreground');
    else if (visitWindow) void restoreVisit(visitWindow);
    else void fresh();
    return () => {
      ++epoch.current;
      ++request.current;
    };
  }, [key, visitId, accountId, visits, fresh, revalidate, restoreVisit]);
  useEffect(() => {
    if (state.key !== key || !state.page || state.loading) return;
    if (visitId && loadedVisit.current !== visitId) return;
    const saved: Saved = {
      owner,
      accountId,
      visitId,
      page: state.page,
      firstIndex: state.firstIndex,
      anchor: anchor.current.id,
      offset: anchor.current.offset,
      expanded,
    };
    if (visitId)
      visits.set<VisitWindow>(visitId, `inbox-window:${key}`, {
        accountId,
        ids: state.page.items.map((item) => item.id),
        olderCursor: state.page.olderCursor,
        newerCursor: state.page.newerCursor,
        firstIndex: state.firstIndex,
        anchor: anchor.current.id,
        offset: anchor.current.offset,
        expanded,
      });
    sessions.delete(key);
    sessions.set(key, saved);
    while (new Set([...sessions.values()].map((value) => value.owner)).size > 4) {
      const oldest = sessions.values().next().value!.owner;
      for (const [savedKey, value] of sessions) if (value.owner === oldest) sessions.delete(savedKey);
    }
  }, [state, expanded, key, owner, accountId, visitId, visits]);
  // A committed change during a boundary read or verification must check the window that actually lands.
  useEffect(() => {
    if (!pendingRevalidation.current || state.key !== key || state.loading || state.busy || inFlight.current !== null)
      return;
    pendingRevalidation.current = false;
    if (!state.page) {
      void fresh();
      return;
    }
    const saved = sessions.get(key);
    if (saved) void revalidate(saved);
  }, [state, key, fresh, revalidate]);
  /** Read the held window again in place, as after a committed source change; a busy window does it after. */
  const revalidateHeld = useCallback(() => {
    const s = latest.current;
    if (s.key !== key) return;
    if (s.loading || s.busy || inFlight.current !== null) {
      pendingRevalidation.current = true;
      return;
    }
    if (!s.page) {
      void fresh();
      return;
    }
    const saved = sessions.get(key);
    if (saved) void revalidate(saved);
    else pendingRevalidation.current = true;
  }, [key, fresh, revalidate]);
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId !== accountId && change.accountId !== 'contacts') return;
        revalidateHeld();
      },
      [accountId, revalidateHeld],
    ),
  );
  const load = async (direction: 'older' | 'newer') => {
    const s = latest.current,
      page = s.key === key ? s.page : null,
      cursor = direction === 'older' ? page?.olderCursor : page?.newerCursor;
    if (!page || !cursor || s.busy || inFlight.current !== null) return;
    const e = epoch.current,
      t = ++request.current;
    inFlight.current = t;
    put((prev) => ({ ...prev, busy: true, error: '' }));
    try {
      const batch = await readRef.current({ cursor, direction });
      if (!valid(e, t)) return;
      const added = batch.items.filter((item) => !page.items.some((old) => old.id === item.id)).length;
      put((prev) => ({
        ...prev,
        busy: false,
        firstIndex: prev.firstIndex - (direction === 'older' ? added : 0),
        page: {
          ...page,
          total: batch.total,
          meta: merger.current ? merger.current(page.meta, batch.meta) : batch.meta,
          items:
            direction === 'older' ? mergeInboxItems(batch.items, page.items) : mergeInboxItems(page.items, batch.items),
          ...(direction === 'older' ? { olderCursor: batch.olderCursor } : { newerCursor: batch.newerCursor }),
        },
      }));
    } catch {
      if (valid(e, t))
        put((prev) => ({
          ...prev,
          busy: false,
          error: 'Could not load this history window. Retry the boundary control.',
        }));
    } finally {
      if (inFlight.current === t) inFlight.current = null;
    }
  };
  const visible = state.key === key ? state : { ...state, page: null, loading: true };
  return {
    ...visible,
    load,
    refresh: fresh,
    /** Read the held window again in place (a shown record's reaction requests changed). */
    revalidate: revalidateHeld,
    expanded,
    toggle: (id: string) =>
      setExpanded((previous) => (previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id])),
    expand: (id: string) => setExpanded((previous) => (previous.includes(id) ? previous : [...previous, id])),
    anchor: () => anchor.current,
    remember: (id: string, offset = 0) => {
      anchor.current = { id, offset };
      if (visitId)
        visits.update<VisitWindow>(visitId, `inbox-window:${key}`, (saved) =>
          saved ? { ...saved, anchor: id, offset } : saved,
        );
      const saved = sessions.get(key);
      if (saved) {
        saved.anchor = id;
        saved.offset = offset;
      }
    },
  };
}
