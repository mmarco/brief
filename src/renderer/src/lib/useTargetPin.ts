import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import type { VirtuosoHandle } from 'react-virtuoso';

/** A fresh opening keeps its target in view at most this long (improve-inbox-reply-composers D3). */
export const PIN_LIMIT_MS = 5000;
/** The target row carries `reader-target--flash` this long after a fresh opening. */
export const HIGHLIGHT_MS = 2000;
// Scrolls this soon after a pin or a layout change come from Virtuoso or the browser, not from the user.
const SETTLE_MS = 150;
const NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab']);
/** The scroller events that can be a user scroll. The target pin and the chat restore loop both stop on them. */
export const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'] as const;
/** One of USER_SCROLL_EVENTS that moves the reading position: any but a key that does not scroll. */
export function isUserScrollIntent(event: Event): boolean {
  return !(event instanceof KeyboardEvent) || NAVIGATION_KEYS.has(event.key);
}

/** Calls `onChange` when anything inside `node` changes markup, inline style or size. */
export function observeLayout(node: HTMLElement, onChange: () => void): () => void {
  const changes = new MutationObserver(onChange);
  changes.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onChange);
  sizes?.observe(node);
  const itemList = node.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
  if (itemList) sizes?.observe(itemList);
  return () => {
    changes.disconnect();
    sizes?.disconnect();
  };
}

/**
 * Keeps a freshly opened target at the top of its list while bodies, media and neighbours settle, and
 * highlights it briefly. It stops at the first user scroll, at `stopRef.current()` (the reply box's first
 * edit) or after PIN_LIMIT_MS. A restored opening keeps its saved position: no pin, no highlight. `topGap` keeps
 * that many pixels free above the target (the Inbox chat reader's floating toolbar rises into them).
 */
export function useTargetPin({
  list,
  scroller,
  index,
  targetId,
  restored,
  stopRef,
  topGap = 0,
}: {
  list: RefObject<VirtuosoHandle>;
  scroller: HTMLElement | null;
  index: number;
  targetId: string | null;
  restored: boolean;
  stopRef?: MutableRefObject<(() => void) | null>;
  topGap?: number;
}): { highlighted: string | null } {
  const [highlighted, setHighlighted] = useState<string | null>(null),
    at = useRef(index),
    stopOwner = useRef(stopRef);
  at.current = index;
  stopOwner.current = stopRef;
  const ready = index >= 0;
  useEffect(() => {
    if (!targetId || restored) return;
    setHighlighted(targetId);
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => {
      clearTimeout(timer);
      setHighlighted(null);
    };
  }, [targetId, restored]);
  useEffect(() => {
    if (!scroller || !targetId || restored || !ready) return;
    const viewport = scroller,
      owner = stopOwner.current;
    let active = true,
      frame = 0,
      settling = false,
      settled: ReturnType<typeof setTimeout> | undefined,
      lastTop = viewport.scrollTop;
    const hold = () => {
      settling = true;
      clearTimeout(settled);
      settled = setTimeout(() => {
        settling = false;
        lastTop = viewport.scrollTop;
      }, SETTLE_MS);
    };
    const pin = () => {
      frame = 0;
      if (!active || at.current < 0) return;
      list.current?.scrollToIndex({
        index: at.current,
        align: 'start',
        ...(topGap ? { offset: -topGap } : {}),
        behavior: 'auto',
      });
      lastTop = viewport.scrollTop;
      hold();
    };
    const schedule = () => {
      if (!active) return;
      hold();
      if (!frame) frame = requestAnimationFrame(pin);
    };
    const onScroll = () => {
      if (settling) lastTop = viewport.scrollTop;
      // A scroll-bar drag has no wheel or key event; only its position shows it.
      else if (Math.abs(viewport.scrollTop - lastTop) > 1) stop();
    };
    const onIntent = (event: Event) => {
      if (isUserScrollIntent(event)) stop();
    };
    const unobserve = observeLayout(viewport, schedule),
      limit = setTimeout(() => stop(), PIN_LIMIT_MS);
    function stop(): void {
      if (!active) return;
      active = false;
      unobserve();
      cancelAnimationFrame(frame);
      clearTimeout(settled);
      clearTimeout(limit);
      viewport.removeEventListener('scroll', onScroll);
      for (const type of USER_SCROLL_EVENTS) viewport.removeEventListener(type, onIntent);
      if (owner?.current === stop) owner.current = null;
    }
    viewport.addEventListener('scroll', onScroll, { passive: true });
    for (const type of USER_SCROLL_EVENTS) viewport.addEventListener(type, onIntent, { passive: true });
    if (owner) owner.current = stop;
    schedule();
    return stop;
  }, [list, scroller, targetId, restored, ready, topGap]);
  return { highlighted };
}
