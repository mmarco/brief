import { createContext, useContext, useEffect, useRef, type MutableRefObject } from 'react';
import { observeLayout, USER_SCROLL_EVENTS, isUserScrollIntent } from './useTargetPin';
/** Capture scrolls within an unchanged virtualized range without borrowing nested discussion rows. */
export function rememberInboxScrollAnchor(
  scroller: HTMLElement,
  attribute: 'data-inbox-message' | 'data-inbox-email',
  remember: (id: string, offset: number) => void,
): void {
  const view = scroller.getBoundingClientRect();
  for (const row of scroller.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
    if (row.closest('.inbox-history-list') !== scroller) continue;
    const box = row.getBoundingClientRect();
    if (box.bottom <= view.top || box.top >= view.bottom) continue;
    const id = row.getAttribute(attribute);
    if (id) remember(id, box.top - view.top);
    return;
  }
}

/** An in-place layout change uses the history owner's current semantic anchor. */
export const ReaderLayoutContext = createContext<{
  adapters: Set<() => () => void>;
  dismissReply: (() => void) | null;
  preserve(change: () => void): void;
} | null>(null);

export function captureInboxLayoutAnchor(
  scroller: HTMLElement,
  attribute: 'data-inbox-message' | 'data-inbox-email',
  remember: (id: string, offset: number) => void,
  locate?: ((id: string, offset: number) => void) | undefined,
): () => void {
  let anchor: { id: string; offset: number } | undefined;
  rememberInboxScrollAnchor(scroller, attribute, (id, offset) => {
    anchor = { id, offset };
  });
  const saved = anchor;
  if (!saved) return () => {};
  remember(saved.id, saved.offset);
  return () => {
    const row = [...scroller.querySelectorAll<HTMLElement>(`[${attribute}]`)].find(
      (node) => node.getAttribute(attribute) === saved.id && node.closest('.inbox-history-list') === scroller,
    );
    if (!row) {
      locate?.(saved.id, saved.offset);
      return;
    }
    const delta = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.offset;
    if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
    remember(saved.id, saved.offset);
  };
}

/** Register with the frame without replacing the virtualizer, window or initial target. */
export function useInboxLayoutAnchor(
  scroller: HTMLElement | null,
  attribute: 'data-inbox-message' | 'data-inbox-email',
  remember: (id: string, offset: number) => void,
  stopRef?: MutableRefObject<(() => void) | null> | undefined,
  beforeLayout?: (() => void) | undefined,
  locate?: ((id: string, offset: number) => void) | undefined,
): void {
  const layout = useContext(ReaderLayoutContext);
  const latest = useRef({ remember, stopRef, beforeLayout, locate });
  latest.current = { remember, stopRef, beforeLayout, locate };
  useEffect(() => {
    if (!layout || !scroller) return;
    let cleanup = () => {};
    let restoreAfterResize: (() => void) | null = null;
    const prepare = (savedRestore?: () => void) => {
      cleanup();
      latest.current.stopRef?.current?.();
      latest.current.beforeLayout?.();
      const restore =
        savedRestore ??
        captureInboxLayoutAnchor(
          scroller,
          attribute,
          (id, offset) => latest.current.remember(id, offset),
          (id, offset) => latest.current.locate?.(id, offset),
        );
      let frame = 0;
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(restore);
      };
      // Virtuoso can report a scroll after the frame changes width and before its new row heights settle.
      // Keep the pre-change anchor through those notifications until the next user scroll.
      restoreAfterResize = schedule;
      const unobserve = observeLayout(scroller, schedule);
      const stop = (event: Event) => {
        if (isUserScrollIntent(event)) cleanup();
      };
      for (const type of USER_SCROLL_EVENTS) scroller.addEventListener(type, stop, { passive: true });
      cleanup = () => {
        restoreAfterResize = null;
        cancelAnimationFrame(frame);
        unobserve();
        for (const type of USER_SCROLL_EVENTS) scroller.removeEventListener(type, stop);
      };
      // The callback runs after the layout mutation. Observe later virtualizer/media measurements too.
      return () => {
        restore();
        schedule();
      };
    };
    const explicitPrepare = () => prepare();
    let width = scroller.getBoundingClientRect().width;
    let snapshot = captureInboxLayoutAnchor(
      scroller,
      attribute,
      (id, offset) => latest.current.remember(id, offset),
      (id, offset) => latest.current.locate?.(id, offset),
    );
    const record = () => {
      snapshot = captureInboxLayoutAnchor(
        scroller,
        attribute,
        (id, offset) => latest.current.remember(id, offset),
        (id, offset) => latest.current.locate?.(id, offset),
      );
    };
    scroller.addEventListener('scroll', record, { passive: true });
    const sizes =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const nextWidth = scroller.getBoundingClientRect().width;
            if (nextWidth !== width && nextWidth > 0) {
              width = nextWidth;
              if (restoreAfterResize) restoreAfterResize();
              else prepare(snapshot)();
            } else record();
          });
    sizes?.observe(scroller);
    layout.adapters.add(explicitPrepare);
    return () => {
      cleanup();
      sizes?.disconnect();
      scroller.removeEventListener('scroll', record);
      layout.adapters.delete(explicitPrepare);
    };
  }, [layout, scroller, attribute]);
}
