/**
 * A chat thread that reads like a chat (search-ask-together): it opens at the
 * newest turn and follows a streaming answer, until the user scrolls away from
 * the bottom to read an earlier turn; returning to the bottom resumes following.
 * `key` changes (a different chat or branch) jump to the newest turn again.
 *
 * The thread scrolls itself above a pinned question box on wide windows, but
 * at compact widths (the pane layout's single scroll, shell.css) its pane
 * scrolls instead. So the hook follows whichever element actually scrolls:
 * the thread itself, or its nearest scrolling ancestor, where "the bottom" is
 * the bottom of the element after the thread (the question box), so following
 * never runs past it into the rail below.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** How close to the bottom still counts as "at the bottom". */
export const STICK_THRESHOLD_PX = 48;

export function atBottom(el: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD_PX;
}

/** The element that scrolls for `el`: itself when it scrolls, else its nearest scrolling ancestor. */
export function scrollerOf(el: HTMLElement): HTMLElement {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const y = getComputedStyle(node).overflowY;
    if (y === 'auto' || y === 'scroll') return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? el;
}

/** Where the follow target ends inside `scroller`'s content, and the scrollTop that shows that end. */
function followTop(el: HTMLElement, scroller: HTMLElement): number {
  if (scroller === el) return el.scrollHeight;
  const anchor = (el.nextElementSibling as HTMLElement | null) ?? el;
  const bottom = anchor.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop;
  return Math.max(0, bottom - scroller.clientHeight);
}

function isFollowing(el: HTMLElement, scroller: HTMLElement): boolean {
  return scroller === el ? atBottom(el) : followTop(el, scroller) - scroller.scrollTop <= STICK_THRESHOLD_PX;
}

/**
 * Returns `release`: a host that moved the thread itself (a restored reading place) stops following at once, so new
 * content does not pin it back before the scroll event that move causes arrives. Returning to the bottom follows again.
 */
export function useStickToBottom(
  ref: RefObject<HTMLElement>,
  key: string,
  content: unknown,
  enabled = true,
): () => void {
  const stuck = useRef(true);
  const lastKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    if (lastKey.current !== key) {
      lastKey.current = key;
      stuck.current = true;
    }
    if (stuck.current) {
      const scroller = scrollerOf(el);
      scroller.scrollTop = followTop(el, scroller);
    }
  }, [ref, key, content, enabled]);
  // Re-resolved as content changes, so crossing the compact breakpoint picks up the new scroller.
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return undefined;
    const scroller = scrollerOf(el);
    const onScroll = (): void => {
      stuck.current = isFollowing(el, scroller);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [ref, key, content, enabled]);
  return useCallback(() => {
    stuck.current = false;
  }, []);
}
