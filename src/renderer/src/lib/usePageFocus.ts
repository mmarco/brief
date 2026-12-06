/**
 * Where focus goes on a paged list (paged-list-views):
 *
 *   a page turn lands  -> the list scrolls into view and takes focus, so the
 *                         next Tab reaches its first row
 *   Back restored page -> the row that was opened takes focus
 *
 * Rows carry `data-row-id`; focus goes to the first focusable element inside
 * the row (its link or button), or the row itself.
 */
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusRow(list: HTMLElement | null, id: string): boolean {
  const row = Array.from(list?.querySelectorAll<HTMLElement>('[data-row-id]') ?? []).find(
    (node) => node.dataset.rowId === id,
  );
  const target = row?.matches(FOCUSABLE) ? row : (row?.querySelector<HTMLElement>(FOCUSABLE) ?? row);
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'center' });
  return true;
}

export function usePageFocus(
  list: RefObject<HTMLElement>,
  turns: number,
  restoredFocusId: string | null,
  rowCount: number,
  enabled = true,
): void {
  const seenTurns = useRef(turns);
  useEffect(() => {
    if (turns === seenTurns.current) return;
    seenTurns.current = turns;
    if (!enabled) return;
    // The list may be its own scroller (Inbox) or scroll with the page (Content).
    // 'nearest' moves the page only when the list's top is out of view, so a
    // list already on screen never scrolls the page title away
    // (tighten-manuscript-design: no title under a sticky bar).
    if (list.current) list.current.scrollTop = 0;
    list.current?.scrollIntoView?.({ block: 'nearest' });
    list.current?.focus({ preventScroll: true });
  }, [turns, list, enabled]);
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !restoredFocusId || rowCount === 0 || restored.current === restoredFocusId) return;
    if (focusRow(list.current, restoredFocusId)) restored.current = restoredFocusId;
  }, [restoredFocusId, rowCount, list, enabled]);
}

/**
 * A list that stays mounted while its selection lives in the URL (the card
 * tabs): when the selection clears (Back, or a close), focus returns to the
 * row that was selected.
 */
export function useReturnFocus(list: RefObject<HTMLElement>, selectedId: string | null): void {
  const last = useRef<string | null>(selectedId);
  useEffect(() => {
    const previous = last.current;
    last.current = selectedId;
    if (selectedId !== null || previous === null) return;
    const timer = window.setTimeout(() => {
      focusRow(list.current, previous);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedId, list]);
}
