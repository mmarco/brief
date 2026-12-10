import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { focusRow } from '../lib/usePageFocus';
import type { InboxConversationScope } from '../../../shared/web/inboxConversations';
import { useInboxConversationPages } from './useInboxConversationPages';

type Window = ReturnType<typeof useInboxConversationPages>;
type Publish = (id: string, page: Window | null) => void;

/** Each open group owns an independent cursor, read-state holds and visit restoration. */
const GroupWindow = memo(function GroupWindow({
  id,
  query,
  visit,
  publish,
  windowKey,
}: {
  id: string;
  windowKey: string;
  query: string;
  visit: string;
  publish: Publish;
}) {
  const scope = JSON.parse(query) as InboxConversationScope;
  const page = useInboxConversationPages({ ...scope, priorityWindow: { groupId: id } }, true, visit, visit);
  useLayoutEffect(() => {
    publish(windowKey, page);
  });
  useLayoutEffect(() => () => publish(windowKey, null), [windowKey, publish]);
  return null;
});

export function useInboxPriorityWindows(
  scope: InboxConversationScope,
  enabled: boolean,
  visit: string,
  sectionOpen: boolean,
) {
  const query = JSON.stringify(scope);
  const summary = useInboxConversationPages({ ...scope, priorityWindow: 'first' }, enabled, visit, visit, sectionOpen);
  const headings = [...(summary.priorityGroups ?? [])];
  const first = headings[0]?.group.id;
  const [windows, setWindows] = useState<ReadonlyMap<string, Window>>(() => new Map());
  const publish = useCallback<Publish>((id, page) => {
    setWindows((prev) => {
      const next = new Map(prev);
      if (page) next.set(id, page);
      else next.delete(id);
      return next;
    });
  }, []);
  const keyOf = (id: string) => JSON.stringify([query, visit, id]);
  const windowOf = (id: string) => windows.get(keyOf(id));
  for (const [key, page] of windows) {
    const group = page.groups[0]?.priorityGroup;
    if (group && key === keyOf(group.id) && !headings.some((h) => h.group.id === group.id))
      headings.push({ group, rank: Number.MAX_SAFE_INTEGER, count: 0, unreadCount: 0 });
  }
  const open = enabled && sectionOpen ? headings.map(({ group }) => group.id) : [];
  // A summary and its independently refreshed group pages can straddle a matching write.
  // Publish each conversation once, from the highest-ranked group that still owns it.
  const active: Window[] = [];
  const groups: Window['groups'] = [];
  const rows: Window['rows'] = [];
  const seen = new Set<string>();
  for (const id of open) {
    const window = windowOf(id);
    const page = window?.ready || id !== first ? window : summary;
    if (!page) continue;
    active.push(page);
    for (const [index, row] of page.groups.entries()) {
      if (row.priorityGroup?.id !== id || seen.has(row.key)) continue;
      seen.add(row.key);
      groups.push(row);
      rows.push(page.rows[index]!);
    }
  }
  const previousTurns = useRef(new Map<string, number>());
  useEffect(() => {
    for (const id of open) {
      const page = windowOf(id);
      if (!page) continue;
      const key = keyOf(id);
      const turns = page.pages.turns;
      const previous = previousTurns.current.get(key);
      previousTurns.current.set(key, turns);
      if (previous === undefined || previous === turns) continue;
      const list = document.querySelector<HTMLElement>('[data-testid="inbox-attention-list"]');
      const groupHeader = [...(list?.querySelectorAll<HTMLElement>('li[data-done-group]') ?? [])].find(
        (el) => el.dataset.doneGroup === id,
      );
      const firstRow = page.groups[0];
      if (!firstRow || !focusRow(list, firstRow.key)) groupHeader?.querySelector<HTMLElement>('h3')?.focus();
    }
  }, [windows]);
  const attention = {
    ...summary,
    summaries: new Map(active.flatMap((page) => [...page.summaries])),
    restoreFocusId: active.find((page) => page.restoreFocusId)?.restoreFocusId ?? null,
    groups,
    rows,
    hold: (key: string) => active.forEach((page) => page.hold(key)),
    release: () => active.forEach((page) => page.release()),
    releaseKey: (key: string) => active.forEach((page) => page.releaseKey(key)),
    reread: () => {
      summary.reread();
      for (const page of active) if (page !== summary) page.reread();
    },
    reload: () => {
      summary.reload();
      for (const page of active) if (page !== summary) page.reload();
    },
    remember: (key: string) => active.find((page) => page.groups.some((row) => row.key === key))?.remember(key),
  };
  const subscriptions = open.map((id) => (
    <GroupWindow key={keyOf(id)} id={id} windowKey={keyOf(id)} query={query} visit={visit} publish={publish} />
  ));
  return {
    windowsReady: open.every((id) => windowOf(id)?.ready),
    position: open
      .map((id) => [id, windowOf(id)?.pages.index])
      .flat()
      .join('|'),
    attention,
    headings,
    windowOf,
    windows,
    subscriptions,
  };
}
