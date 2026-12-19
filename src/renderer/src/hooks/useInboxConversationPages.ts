import { useReadDay } from '../lib/useReadDay';
import { InboxPageSummaries, type InboxSummarySnapshot } from './inboxPageSummaries';
import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  INBOX_PAGE_SIZE,
  type InboxConversationPage,
  type InboxConversationRow,
  type InboxConversationScope,
} from '../../../shared/web/inboxConversations';
import { createPositionStore, useCursorPages, usePositionForVisit, useSavedPosition } from '../lib/useCursorPages';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';
import { purgeReaches, useSourceEvidencePurged } from '../lib/sourceEvidencePurge';
import type { SourceDataChange } from '../../../shared/web/sourceDataChange';
import { READ_STATE_CHANGED } from '../lib/useInboxFilterCounts';
import { inboxWarmCountKey, inboxWarmKey, warmPages } from '../lib/warmPages';
import { ChatMuteClock } from '../lib/chatMuteClock';
import { useNavigationVisitStore, useOptionalNavigationHistory } from '../lib/navigationHistoryContext.js';
const positions = createPositionStore(32);
export const isInboxChanged = (error: unknown): boolean => /inbox-conversations-changed/.test(String(error));
/** A conversation's target, history and context reads are fenced on main; a fresh one (no cursor) may retry twice. */
export async function freshInboxRead<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      // The shared held-history reader also serves Ask's independently fenced port.
      const changed = isInboxChanged(error) || /ask-thread-changed/.test(String(error));
      if (!changed || attempt === 2) throw error;
    }
  }
}
interface HeldGroup {
  group: InboxConversationRow;
  index: number;
}
const NO_HOLDS: ReadonlyMap<string, HeldGroup> = new Map();
const NO_SUMMARIES: InboxSummarySnapshot['byId'] = new Map();
/** Page 1 asks for `INBOX_PAGE_SIZE` (25) rows; with at most 25 held it never shows more than the server bound of 50. */
const MAX_HELD = 50 - INBOX_PAGE_SIZE;
/** The server's page with each held group it no longer returns put back, read, at its shown place. */
function withHeld(rows: InboxConversationRow[], holds: ReadonlyMap<string, HeldGroup>): InboxConversationRow[] {
  if (!holds.size) return rows;
  const listed = new Set(rows.map((row) => row.key));
  const out = [...rows];
  for (const { group, index } of [...holds.values()].sort((a, b) => a.index - b.index))
    if (!listed.has(group.key))
      out.splice(Math.min(index, out.length), 0, { ...group, unreadCount: 0, targetUnread: false });
  return out;
}
/** Counts ride with the same grouped snapshot. Later pages retain their rows until an explicit restart. */
export function useInboxConversationPages(
  scope: InboxConversationScope,
  enabled: boolean,
  historyKey: string,
  visit: string,
  pageEnabled = true,
) {
  const day = useReadDay();
  const scopeKey = JSON.stringify([scope, day]),
    key = `groups|${scopeKey}|${visit}`,
    slot = `${historyKey}|${scopeKey}`,
    warmKey = inboxWarmKey(scope);
  const [count, setCount] = useState<{ key: string; page: InboxConversationPage } | null>(null),
    [countError, setCountError] = useState({ key: scopeKey, error: '', ticket: 0 });
  const generation = useRef<{ key: string; value: string } | null>(null);
  const active = useRef({ key: scopeKey, enabled, pageEnabled, alive: true });
  active.current = { key: scopeKey, enabled, pageEnabled, alive: true };
  const [summaryState, setSummaryState] = useState<InboxSummarySnapshot | null>(null);
  const [summaryDelivery] = useState(
    () =>
      new InboxPageSummaries(
        (key) =>
          active.current.alive && active.current.enabled && active.current.pageEnabled && active.current.key === key,
        setSummaryState,
      ),
  );
  useEffect(() => {
    active.current.alive = true;
    return () => {
      active.current.alive = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled || !pageEnabled) summaryDelivery.clear();
  }, [enabled, pageEnabled, summaryDelivery]);
  const accessRevision = useRef(0);
  const request = useRef(0),
    accepted = useRef(0);
  const current = (requestedScope: string, ticket: number) =>
    active.current.alive &&
    active.current.enabled &&
    active.current.key === requestedScope &&
    ticket >= accepted.current;
  const accept = (page: InboxConversationPage, requestedScope: string, ticket: number): boolean => {
    if (!current(requestedScope, ticket)) return false;
    accepted.current = ticket;
    generation.current = { key: requestedScope, value: page.generation };
    setCount({ key: requestedScope, page });
    setCountError((previous) =>
      previous.key === requestedScope && previous.ticket > ticket
        ? previous
        : { key: requestedScope, error: '', ticket },
    );
    return true;
  };
  /*
   * Every page and count is read in one snapshot and names its generation
   * (refactoring-roadmap-2026-10 D4): main no longer refuses a read a check
   * overtook, so nothing here retries on a fence. A newer count may still
   * accept another generation while this page was in flight; a first page is
   * then read once more (the refresh a new generation asks for), and a later
   * page's cursor belongs to the old state, so it is refused as stale.
   */
  const read = useCallback(
    async (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') => {
      const fetch = async () => {
        const revision = accessRevision.current;
        const ticket = ++request.current;
        const page = await (lane === 'background' ? brief('background') : brief()).listInboxConversations({
          ...(JSON.parse(scopeKey)[0] as InboxConversationScope),
          limit: INBOX_PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        });
        return {
          revision,
          page,
          overtaken:
            ticket < accepted.current &&
            generation.current?.key === scopeKey &&
            generation.current.value !== page.generation,
          ticket,
        };
      };
      let result = await fetch();
      if (result.overtaken && cursor) throw new Error('inbox-conversations-changed');
      if (result.overtaken) result = await fetch();
      // A purge or model change can arrive while the reader still holds an older SQLite snapshot.
      while (result.revision !== accessRevision.current) {
        if (cursor || !active.current.alive || active.current.key !== scopeKey || !active.current.enabled)
          throw new Error('inbox-conversations-changed');
        result = await fetch();
      }
      // An accepted page 1 is the freshest this scope has: the next visit opens on it (speed-inbox-and-unread D2).
      const acceptedPage = accept(result.page, scopeKey, result.ticket);
      if (acceptedPage && scope.mode === 'prioritized' && scope.bucket === 'attention' && pageEnabled) {
        summaryDelivery.accept(
          scopeKey,
          {
            ...(JSON.parse(scopeKey)[0] as InboxConversationScope),
            limit: INBOX_PAGE_SIZE,
            ...(cursor ? { cursor } : {}),
          },
          result.page,
        );
      }
      if (acceptedPage && !cursor && warmPages.isPrepared(warmKey))
        warmPages.set(
          warmKey,
          { items: result.page.rows, nextCursor: result.page.nextCursor, meta: result.page },
          result.page.rows.map((row) => row.conversation.accountId),
        );
      return { items: result.page.rows, nextCursor: result.page.nextCursor, meta: result.page };
    },
    [scopeKey, warmKey, scope.mode, scope.bucket, pageEnabled, summaryDelivery],
  );
  // While the list reads its own page 1 the warmer leaves this key alone.
  useEffect(() => (enabled && pageEnabled ? warmPages.hold(warmKey) : undefined), [warmKey, enabled, pageEnabled]);
  // Only the exact request's prepared page, taken when the list turns on, so a quiet re-read never swaps it under the user.
  const pageOn = enabled && pageEnabled;
  const initial = useMemo(
    () =>
      pageOn && warmPages.isPrepared(warmKey)
        ? warmPages.get<InboxConversationRow, InboxConversationPage>(warmKey)
        : undefined,
    [key, pageOn],
  );
  // Taken when the list turns on, so a count dropped while it was off never draws (warm-prioritized-inbox-open D2, D6).
  const preparedCounts = useMemo(
    () => (enabled ? warmPages.getCounts(inboxWarmCountKey(scope)) : undefined),
    [key, enabled],
  );
  const savedPosition = usePositionForVisit(positions, slot);
  // A new order opens on page 1 (inbox-filters "A change of Sort SHALL return the list to page 1"), also an order this
  // visit paged before: its saved page is not restored. Back to a list in the same order still restores its page.
  const order = scope.sort ?? 'newest';
  const shownOrder = useRef(order);
  // A list on at the change reads page 1 at once; this render's saved position is the old one, so it is not used.
  const reordered = shownOrder.current !== order;
  const visitId = useOptionalNavigationHistory()?.visitId;
  const visits = useNavigationVisitStore();
  useEffect(() => {
    if (shownOrder.current === order) return;
    shownOrder.current = order;
    // A list off at the change (a collapsed bucket, a list not yet ready) opens later: drop the new order's saved page.
    positions.delete(slot);
    if (visitId) visits.update(visitId, `cursor:${slot}`, () => undefined);
  }, [order, slot, visitId, visits]);
  const grouped = useCursorPages({
      key,
      read,
      enabled: enabled && pageEnabled,
      restore: reordered ? undefined : savedPosition,
      initial,
    }),
    saved = useSavedPosition(positions, slot, grouped, enabled && pageEnabled);
  const refreshCounts = useCallback(
    (lane: 'foreground' | 'background' = 'background') => {
      if (!enabled) return;
      let live = true;
      const ticket = ++request.current;
      void (lane === 'background' ? brief('background') : brief())
        .listInboxConversations({ ...(JSON.parse(scopeKey)[0] as InboxConversationScope), countsOnly: true, limit: 1 })
        .then(
          (page) => {
            if (!live || !current(scopeKey, ticket)) return;
            const changed = generation.current?.key === scopeKey && generation.current.value !== page.generation;
            if (accept(page, scopeKey, ticket) && changed) grouped.changed();
          },
          (error) => {
            if (live && current(scopeKey, ticket))
              setCountError((previous) =>
                previous.key === scopeKey && previous.ticket > ticket
                  ? previous
                  : { key: scopeKey, error: String(error), ticket },
              );
          },
        );
      return () => {
        live = false;
      };
    },
    [enabled, scopeKey, grouped.changed],
  );
  /*
   * Unread page 1 keeps the groups the user chose (fix-unread-held-row-and-approval-card D1): a re-read the
   * user did not ask for (`grouped.changed()`) may drop a read group, and it stays at its shown place, drawn
   * read, until an explicit list read: Refresh, Retry, a page turn, a new list key or the list switched off
   * (a mode change, a collapsed bucket). Counts, the total and warm pages stay the server's. A group whose
   * records left Brief (an account's removal, a Delete from Brief) is never kept.
   */
  const [held, setHeld] = useState<{ key: string; groups: ReadonlyMap<string, HeldGroup> }>(() => ({
    key,
    groups: new Map(),
  }));
  if (held.key !== key || (!(enabled && pageEnabled) && held.groups.size)) setHeld({ key, groups: new Map() });
  const releaseWhere = useCallback((reaches: (group: InboxConversationRow) => boolean): void => {
    setHeld((previous) => {
      const kept = [...previous.groups].filter(([, { group }]) => !reaches(group));
      return kept.length === previous.groups.size ? previous : { key: previous.key, groups: new Map(kept) };
    });
  }, []);
  useSourceEvidencePurged((change) => {
    accessRevision.current++;
    summaryDelivery.remove((id, account) => purgeReaches(change, id, account));
    releaseWhere(
      (group) =>
        purgeReaches(change, group.targetId, group.conversation.accountId) ||
        purgeReaches(change, group.representative.id),
    );
  });
  // Committed facts include equal-total membership and local read changes. File progress alone cannot change the generation.
  useSourceDataChanged(
    useCallback(
      (change: SourceDataChange) => {
        if (change.removal) {
          accessRevision.current++;
          summaryDelivery.remove((_id, account) => account === change.accountId);
          releaseWhere((group) => group.conversation.accountId === change.accountId);
        }
        refreshCounts();
      },
      [refreshCounts, releaseWhere, summaryDelivery],
    ),
  );
  // Every row carries its stars (consolidate-inbox-filters): a Brief star announces only an Inbox change, and a
  // Chat rail Favorite (a chat's Brief star) only a Chat one. Each moves the generation, so the rows re-read.
  useEffect(() => {
    const offInbox = brief().onInboxLocalChanged?.((change) => {
      if (change.kind === 'priority-summary-route') {
        accessRevision.current++;
        summaryDelivery.clear();
        if (enabled && pageEnabled) grouped.refresh();
        return;
      }
      // A Done mark (prioritized-attention-by-turn) moves rows between Needs your attention and For your information; a
      // priorities write or a matching batch (add-inbox-priorities D9) moves and re-groups them, in place.
      if (
        change.kind === 'stars' ||
        change.kind === 'attention-conversation' ||
        change.kind === 'attention-done' ||
        change.kind === 'priorities'
      )
        refreshCounts();
    });
    const offChat = brief().onChatLocalChanged?.((change) => {
      if (change.kind === 'favorites') refreshCounts();
    });
    return () => {
      offInbox?.();
      offChat?.();
    };
  }, [refreshCounts, enabled, pageEnabled, grouped.refresh, summaryDelivery]);
  // Only iMessage/WhatsApp unread membership ages without a committed change. Mail and Slack use stored read facts.
  useEffect(() => {
    const stop = pageEnabled ? undefined : refreshCounts('foreground');
    const timer =
      !scope.source || scope.source === 'imessage' || scope.source === 'whatsapp'
        ? window.setInterval(refreshCounts, 30000)
        : undefined;
    const changed = () => {
      refreshCounts();
    };
    window.addEventListener(READ_STATE_CHANGED, changed);
    window.addEventListener('focus', changed);
    return () => {
      stop?.();
      if (timer !== undefined) clearInterval(timer);
      window.removeEventListener(READ_STATE_CHANGED, changed);
      window.removeEventListener('focus', changed);
    };
  }, [refreshCounts, scope.source, pageEnabled]);
  const nextChangeAt = count?.key === scopeKey ? count.page.nextChangeAt : grouped.meta?.nextChangeAt;
  useEffect(() => {
    if (!enabled || nextChangeAt == null) return;
    const clock = new ChatMuteClock((now) => (nextChangeAt > now ? nextChangeAt : null), refreshCounts);
    clock.schedule();
    return () => clock.stop();
  }, [enabled, nextChangeAt, refreshCounts]);
  const cursorChanged = isInboxChanged(grouped.error);
  useEffect(() => {
    if (cursorChanged && grouped.restored && !grouped.rows.length) grouped.refresh({ fromStart: true });
  }, [cursorChanged, grouped.restored, grouped.rows.length, grouped.refresh]);
  const holds = held.key === key ? held.groups : NO_HOLDS;
  const groups = withHeld(grouped.rows, grouped.index === 0 ? holds : NO_HOLDS);
  // While the server still lists a held group its latest row is the one kept, so a later drop shows its stars and preview.
  useEffect(() => {
    if (grouped.index !== 0) return;
    setHeld((previous) => {
      if (previous.key !== key || !previous.groups.size) return previous;
      let next: Map<string, HeldGroup> | null = null;
      for (const row of grouped.rows) {
        const kept = previous.groups.get(row.key);
        if (!kept || kept.group === row) continue;
        next ??= new Map(previous.groups);
        next.set(row.key, { ...kept, group: row });
      }
      return next ? { key, groups: next } : previous;
    });
  }, [grouped.rows, grouped.index, key]);
  // Every hold goes: an explicit read of this list, or of the whole Inbox list (Mark all read).
  const release = (): void => {
    setHeld((previous) => (previous.groups.size ? { key: previous.key, groups: new Map() } : previous));
  };
  const hold = (groupKey: string): void => {
    if (!scope.unread || grouped.index !== 0) return;
    const index = groups.findIndex((group) => group.key === groupKey);
    const group = groups[index];
    if (!group) return;
    setHeld((previous) =>
      previous.key !== key || previous.groups.has(groupKey) || previous.groups.size >= MAX_HELD
        ? previous
        : { key, groups: new Map(previous.groups).set(groupKey, { group, index }) },
    );
  };
  const stale = grouped.stale || cursorChanged;
  const restart = (_options?: { quiet?: boolean; fromStart?: boolean }) => {
    release();
    grouped.refresh({ fromStart: true });
  };
  const explicit = (move: () => void) => (): void => {
    release();
    move();
  };
  const pages = {
    ...grouped,
    next: stale ? restart : explicit(grouped.next),
    previous: stale ? restart : explicit(grouped.previous),
    refresh: restart,
    retry: stale ? restart : explicit(grouped.retry),
  };
  const meta = (count?.key === scopeKey ? count.page : grouped.meta) ?? preparedCounts;
  const visibleCountError = countError.key === scopeKey ? countError.error : '';
  // The existing three-line presentation receives a stable row identity, while the native stored IDs remain on group rows.
  // A row of grouped Needs your attention carries its priority group, for the subheaders (add-inbox-priorities D11).
  const rows = groups.map((g) => ({
    ...g.representative,
    id: g.key,
    unread: g.unreadCount > 0,
    ...(g.targetAttention ? { attention: g.targetAttention } : {}),
    ...(g.priorityGroup ? { priorityGroup: g.priorityGroup } : {}),
  }));
  return {
    groups,
    rows,
    summaries: enabled && pageEnabled && summaryState?.key === scopeKey ? summaryState.byId : NO_SUMMARIES,
    pages,
    priorityGroups: meta?.priorityGroups,
    total: meta?.conversationCount ?? null,
    messageTotal: meta?.messageCount ?? null,
    ready: grouped.loaded,
    loading: enabled && (!grouped.loaded || grouped.loading),
    rowsStale: stale,
    restoreFocusId: grouped.restoredFocusId,
    error: cursorChanged ? '' : grouped.error,
    countsError: visibleCountError,
    countsReady: !!meta,
    /** The generation of the newest page or count this section accepted, null before the first. */
    generation: count?.key === scopeKey ? count.page.generation : null,
    reload: () => {
      release();
      if (pageEnabled) restart();
      else refreshCounts('foreground');
    },
    /**
     * Re-reads the shown page at its own cursor, after a write made here (a Done mark, a rule): the user stays on the
     * page. A later page's cursor from before the write may be refused; the page then keeps its rows and turns stale
     * ("Refresh this page"), so a later page also re-reads its counts: they move with no reload by the user. A collapsed
     * section re-reads its counts.
     */
    reread: (): void => {
      if (enabled && pageEnabled) grouped.refresh();
      if (!(enabled && pageEnabled) || grouped.index > 0) refreshCounts('foreground');
    },
    remember: saved.remember,
    hold,
    release,
    /** Lets one held group go (a Done or a Mute on it), so the next read does not put it back. */
    releaseKey: (groupKey: string): void => releaseWhere((group) => group.key === groupKey),
  };
}
