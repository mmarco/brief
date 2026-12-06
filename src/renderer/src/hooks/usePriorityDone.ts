/**
 * The done counts and done lists of Needs your attention (add-inbox-priorities D8, task 6.4; inbox-priorities "Each
 * group counts its done conversations"). It reads each group's "N done" together with the priorities, as one pair, so a
 * count is never drawn under the text or rank of another snapshot: the priorities give each counted group its subheader
 * (`text`, Today mark) and its rank (`groupPosition`; Always ranks last). A count whose id has no active priority in the
 * pair's snapshot is left out until the next read. An older pair that lands after a newer refresh started is dropped.
 *
 * The pair re-reads on the Inbox change kinds `attention-done` (a Done or its Undo) and `priorities` (a priorities
 * write, a matching batch, the new-day Reset), on each new generation that the Needs your attention section accepts (a
 * read, a rule, a mute, a Contact or a source change), and on a new scope (source, account, All/Unread). A group's done
 * conversations are read only while its list is open, through every page of the read; a re-read keeps an open list open
 * and keeps its rows until the new rows land. A count that drops to 0 closes its list. The open lists belong to the
 * scope: a new scope starts with every list hidden, and the lists of an earlier scope do not come back with it.
 *
 * Under Unread a done row the user opened (so read) is held: a later read that no longer lists it puts it back at
 * its place, drawn read, until the list is hidden, the scope changes, or its Done is taken back (`release`), as a chosen
 * waiting row is held (fix-unread-held-row-and-approval-card D1).
 *
 * Failures: a done list whose read fails keeps the rows it showed (none on a first read), stays open and reports
 * `errorOf`; `retry` reads it again. The error stays while a later read runs and clears only when a read succeeds, so
 * the page's alert is not removed and announced again on each change. While a read of the list runs (`readingOf`),
 * `retry` sends nothing more. A failed pair is a background read: it keeps the last shown counts, shows no
 * error, and the pair reads again on the next change.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { brief } from '../lib/brief.js';
import type {
  InboxConversationRow,
  InboxPriorityDoneCount,
  InboxPriorityDoneScope,
  InboxPriorityGroup,
} from '../../../shared/web/inboxConversations';
import type { Priority } from '../../../shared/web/types/priorities';

/** The Always group's rank: after every priority group. */
export const ALWAYS_RANK = Number.MAX_SAFE_INTEGER;
/** The largest page the done read serves; a list follows `nextCursor` until the read has no more. */
const DONE_PAGE_SIZE = 50;
/** A list whose cursor a change refused starts again from its first page, at most this many times per read. */
const RESTARTS = 2;

/** One counted group: its subheader, its rank in the group order, and its "N done" (above 0). */
export interface PriorityDoneGroup {
  group: InboxPriorityGroup;
  rank: number;
  count: number;
}

export interface PriorityDone {
  /** Each counted group with a known rank, in group order. */
  groups: readonly PriorityDoneGroup[];
  /** The group's "N done", 0 when it has none (or its id is not active in the snapshot). */
  countOf(groupId: string): number;
  /** The rank of a group id in the snapshot (an active priority's group position, Always last), else null. */
  rankOf(groupId: string): number | null;
  isOpen(groupId: string): boolean;
  /** Shows or hides the group's done conversations; showing reads them. */
  toggle(groupId: string): void;
  /** The open group's done conversations as last read (`[]` before its first read lands). */
  rowsOf(groupId: string): readonly InboxConversationRow[];
  /** True once the open group's list has landed at least once for its latest read. */
  loadedOf(groupId: string): boolean;
  /** True when the open group's latest list read failed; its last rows stay. */
  errorOf(groupId: string): boolean;
  /** True while a read of the open group's done list runs. */
  readingOf(groupId: string): boolean;
  /** Reads the open group's done list again, after a failure; nothing while a read of it runs. */
  retry(groupId: string): void;
  /** Hides the open group's failure (the user acts on the list again, for example an undo from it). */
  clearFailure(groupId: string): void;
  /** Under Unread: keeps a shown done row the user opened in its list, at its place, drawn read. */
  hold(groupId: string, rowKey: string): void;
  /** Lets a held row go in every group (its Done is taken back). */
  release(rowKey: string): void;
  /** Re-reads the counts and every open list, as a change of kind `attention-done` does. */
  refresh(): void;
}

interface Snapshot {
  key: string;
  groups: PriorityDoneGroup[];
  /** Every rank the snapshot knows: the active priorities and Always. */
  ranks: ReadonlyMap<string, number>;
}
interface DoneList {
  rows: InboxConversationRow[];
  loaded: boolean;
  failed: boolean;
  reading: boolean;
}

const isChanged = (error: unknown): boolean => /inbox-conversations-changed/.test(String(error));

interface Held {
  row: InboxConversationRow;
  index: number;
}
/** The read's rows with each held row it no longer lists put back at its place, drawn read. */
function withHeld(rows: InboxConversationRow[], held: ReadonlyMap<string, Held> | undefined): InboxConversationRow[] {
  if (!held?.size) return rows;
  const listed = new Set(rows.map((row) => row.key));
  const out = [...rows];
  for (const { row, index } of [...held.values()].sort((a, b) => a.index - b.index))
    if (!listed.has(row.key))
      out.splice(Math.min(index, out.length), 0, { ...row, unreadCount: 0, targetUnread: false });
  return out;
}

/** The pair as one snapshot: counts with an active priority (or Always), joined with its subheader and rank. */
function joinPair(key: string, counts: readonly InboxPriorityDoneCount[], priorities: readonly Priority[]): Snapshot {
  const ranks = new Map<string, number>([['always', ALWAYS_RANK]]);
  const groupOf = new Map<string, InboxPriorityGroup>([['always', { id: 'always' }]]);
  for (const p of priorities)
    if (p.groupPosition !== null) {
      ranks.set(p.id, p.groupPosition);
      groupOf.set(p.id, { id: p.id, text: p.text, today: p.todayMarkedAt !== null });
    }
  const groups = counts.flatMap(({ groupId, count }): PriorityDoneGroup[] => {
    const group = groupOf.get(groupId),
      rank = ranks.get(groupId);
    return group && rank !== undefined && count > 0 ? [{ group, rank, count }] : [];
  });
  groups.sort((a, b) => a.rank - b.rank);
  return { key, groups, ranks };
}

export function usePriorityDone(
  scope: InboxPriorityDoneScope,
  enabled: boolean,
  /** The generation that the Needs your attention section last accepted; a new one re-reads the pair. */
  generation?: string | null,
): PriorityDone {
  const key = JSON.stringify(scope);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [open, setOpen] = useState<{ key: string; ids: ReadonlySet<string> }>({ key, ids: new Set() });
  const [lists, setLists] = useState<{ key: string; byGroup: ReadonlyMap<string, DoneList> }>({
    key,
    byGroup: new Map(),
  });
  const live = useRef({ key, enabled, alive: true });
  live.current = { key, enabled, alive: true };
  // Set again in the body: development StrictMode runs the cleanup and then the effect again with no render between.
  useEffect(() => {
    live.current.alive = true;
    return () => {
      live.current.alive = false;
    };
  }, []);
  /** Only the newest pair answers; each list has its own sequence. */
  const pairSeq = useRef(0);
  const listSeq = useRef(new Map<string, number>());
  /** The sequence of each list read in flight, so a Retry sends no second read. */
  const inFlight = useRef(new Map<string, number>());
  const openNow = useRef<ReadonlySet<string>>(new Set());
  /** The held done rows of the current scope, per group (Unread only). */
  const holds = useRef<{ key: string; byGroup: Map<string, Map<string, Held>> }>({ key, byGroup: new Map() });
  if (holds.current.key !== key) holds.current = { key, byGroup: new Map() };
  // A new scope starts with every list hidden and no rows; an earlier scope's lists are dropped, not kept for later.
  if (open.key !== key) setOpen({ key, ids: new Set() });
  if (lists.key !== key) setLists({ key, byGroup: new Map() });
  const openIds = open.key === key ? open.ids : new Set<string>();
  openNow.current = openIds;
  const current = (requested: string): boolean =>
    live.current.alive && live.current.enabled && live.current.key === requested;

  const readList = useCallback(
    (groupId: string): void => {
      const requested = key;
      const seq = (listSeq.current.get(groupId) ?? 0) + 1;
      listSeq.current.set(groupId, seq);
      const base = JSON.parse(requested) as InboxPriorityDoneScope;
      const settle = (change: (held: DoneList | undefined) => DoneList): void =>
        setLists((previous) => {
          const byGroup = new Map(previous.key === requested ? previous.byGroup : []);
          byGroup.set(groupId, change(byGroup.get(groupId)));
          return { key: requested, byGroup };
        });
      const answers = (): boolean => current(requested) && listSeq.current.get(groupId) === seq;
      inFlight.current.set(groupId, seq);
      // The rows and a failure stay until the read lands; the list shows that a read runs.
      setLists((previous) => {
        const held = previous.key === requested ? previous.byGroup.get(groupId) : undefined;
        if (!held || held.reading) return previous;
        return { key: requested, byGroup: new Map(previous.byGroup).set(groupId, { ...held, reading: true }) };
      });
      void (async () => {
        let rows: InboxConversationRow[] = [];
        let cursor: string | null = null;
        for (let restarts = 0; ;) {
          try {
            const page = await brief().listPriorityDoneConversations({
              ...base,
              groupId,
              limit: DONE_PAGE_SIZE,
              ...(cursor ? { cursor } : {}),
            });
            if (!answers()) return;
            rows = [...rows, ...page.rows];
            cursor = page.nextCursor;
            if (!cursor) break;
          } catch (error) {
            // A change between pages refuses the old cursor: read the list again from its start.
            if (cursor && isChanged(error) && restarts++ < RESTARTS) {
              rows = [];
              cursor = null;
              continue;
            }
            if (answers()) settle((held) => ({ rows: held?.rows ?? [], loaded: true, failed: true, reading: false }));
            return;
          }
        }
        if (!answers()) return;
        // A held row still listed keeps its newest facts.
        const held = holds.current.key === requested ? holds.current.byGroup.get(groupId) : undefined;
        for (const row of rows) {
          const kept = held?.get(row.key);
          if (kept) held!.set(row.key, { ...kept, row });
        }
        settle(() => ({ rows: withHeld(rows, held), loaded: true, failed: false, reading: false }));
      })().finally(() => {
        if (inFlight.current.get(groupId) === seq) inFlight.current.delete(groupId);
      });
    },
    [key],
  );

  const refresh = useCallback((): void => {
    if (!live.current.enabled) return;
    const requested = key;
    const seq = ++pairSeq.current;
    const base = JSON.parse(requested) as InboxPriorityDoneScope;
    // In an async function, so a bridge that cannot answer rejects instead of throwing.
    void (async () => Promise.all([brief().listPriorityDoneCounts(base), brief().listPriorities()]))().then(
      ([counts, view]) => {
        if (!current(requested) || seq !== pairSeq.current) return;
        const next = joinPair(requested, counts, view.priorities);
        setSnapshot(next);
        // A group with no count any more closes its list; every list still open reads again in place.
        const counted = new Set(next.groups.map(({ group }) => group.id));
        const kept = [...openNow.current].filter((id) => counted.has(id));
        if (kept.length !== openNow.current.size) {
          setOpen({ key: requested, ids: new Set(kept) });
          setLists((previous) =>
            previous.key === requested
              ? { key: requested, byGroup: new Map([...previous.byGroup].filter(([id]) => counted.has(id))) }
              : previous,
          );
        }
        for (const id of kept) readList(id);
      },
      // A failed pair is a background read: the last counts stay, with no error, and the next change reads again.
      () => undefined,
    );
  }, [key, readList]);

  useEffect(() => {
    if (!enabled) return;
    refresh();
    const off = brief().onInboxLocalChanged?.((change) => {
      if (change.kind === 'attention-done' || change.kind === 'priorities') refresh();
    });
    return () => off?.();
  }, [enabled, refresh]);
  // A new generation of the attention section (a read, a rule, a mute, a Contact or a source change) re-reads the pair
  // and every open list. The first generation and a new scope need no extra read: the effect above reads them.
  const seenGeneration = useRef(generation);
  useEffect(() => {
    const previous = seenGeneration.current;
    seenGeneration.current = generation;
    if (previous != null && generation != null && previous !== generation) refresh();
  }, [generation, refresh]);

  const shown = enabled && snapshot?.key === key ? snapshot : null;
  const toggle = useCallback(
    (groupId: string): void => {
      const opening = !openNow.current.has(groupId);
      const ids = new Set(openNow.current);
      if (opening) ids.add(groupId);
      else {
        ids.delete(groupId);
        // A hidden list reads nothing more: a read in flight for it is dropped.
        listSeq.current.set(groupId, (listSeq.current.get(groupId) ?? 0) + 1);
        inFlight.current.delete(groupId);
      }
      openNow.current = ids;
      setOpen({ key, ids });
      // Showing or hiding a list is an explicit read: its held rows go.
      holds.current.byGroup.delete(groupId);
      if (opening) readList(groupId);
      else
        setLists((previous) => {
          if (previous.key !== key || !previous.byGroup.has(groupId)) return previous;
          const byGroup = new Map(previous.byGroup);
          byGroup.delete(groupId);
          return { key, byGroup };
        });
    },
    [key, readList],
  );
  const listOf = (groupId: string): DoneList | undefined =>
    shown && openIds.has(groupId) && lists.key === key ? lists.byGroup.get(groupId) : undefined;
  return {
    groups: shown?.groups ?? [],
    countOf: (groupId) => shown?.groups.find(({ group }) => group.id === groupId)?.count ?? 0,
    rankOf: (groupId) => shown?.ranks.get(groupId) ?? null,
    isOpen: (groupId) => !!shown && openIds.has(groupId),
    toggle,
    rowsOf: (groupId) => listOf(groupId)?.rows ?? [],
    loadedOf: (groupId) => listOf(groupId)?.loaded ?? false,
    errorOf: (groupId) => listOf(groupId)?.failed ?? false,
    readingOf: (groupId) => listOf(groupId)?.reading ?? false,
    retry: (groupId) => {
      if (openNow.current.has(groupId) && !inFlight.current.has(groupId)) readList(groupId);
    },
    clearFailure: (groupId) =>
      setLists((previous) => {
        const held = previous.key === key ? previous.byGroup.get(groupId) : undefined;
        if (!held?.failed) return previous;
        return { key, byGroup: new Map(previous.byGroup).set(groupId, { ...held, failed: false }) };
      }),
    hold: (groupId, rowKey) => {
      if ((JSON.parse(key) as InboxPriorityDoneScope).unread !== true || holds.current.key !== key) return;
      const list = listOf(groupId);
      const index = list ? list.rows.findIndex((row) => row.key === rowKey) : -1;
      const row = list?.rows[index];
      if (!row) return;
      const byGroup = holds.current.byGroup;
      byGroup.set(groupId, new Map(byGroup.get(groupId)).set(rowKey, { row, index }));
    },
    release: (rowKey) => {
      for (const held of holds.current.byGroup.values()) held.delete(rowKey);
    },
    refresh,
  };
}
