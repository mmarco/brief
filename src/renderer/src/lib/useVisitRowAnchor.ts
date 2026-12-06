import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useNavigationVisitStore } from './navigationHistoryContext.js';

export interface NavigationViewAnchor {
  itemId: string;
  blockIndex?: number;
  viewportOffset: number;
  focusId?: string;
}

/** A visit keeps only a row identity and its viewport offset; current rows remain the authority. */
export function useVisitRowAnchor(
  rootRef: RefObject<HTMLElement>,
  visitId: string,
  slot: string,
  ready: boolean,
  contentKey = '',
  selector = '[data-row-id]',
  attribute = 'data-row-id',
): void {
  const visits = useNavigationVisitStore();
  const restored = useRef('');
  const key = `${visitId}:${slot}`;
  const scrollOwner = (root: HTMLElement): HTMLElement | null => {
    for (let node: HTMLElement | null = root; node && node !== document.body; node = node.parentElement)
      if (node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))
        return node;
    return null;
  };
  const viewport = (root: HTMLElement): { top: number; bottom: number; owner: HTMLElement | null } => {
    const owner = scrollOwner(root);
    if (owner) {
      const rect = owner.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, owner };
    }
    return { top: 0, bottom: window.innerHeight, owner: null };
  };
  useLayoutEffect(() => {
    if (!visitId || !ready) return;
    const root = rootRef.current;
    if (!root || restored.current === key) return;
    const saved = visits.get<NavigationViewAnchor>(visitId, `anchor:${slot}`);
    if (!saved) {
      restored.current = key;
      return;
    }
    const row = [...root.querySelectorAll<HTMLElement>(selector)].find(
      (node) => node.getAttribute(attribute) === saved.itemId,
    );
    const active = document.activeElement;
    const traversing = active instanceof HTMLElement && !!active.closest('.navigation-history__button');
    const restoreFocus = saved.focusId === saved.itemId && (active === document.body || traversing);
    const focusWithin = (target: HTMLElement): void => {
      const control = target.matches('a,button,[tabindex]')
        ? target
        : target.querySelector<HTMLElement>('a[href],button:not(:disabled),[tabindex]');
      if (control) control.focus({ preventScroll: true });
      else {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    };
    if (!row) {
      visits.update(visitId, `anchor:${slot}`, () => undefined);
      restored.current = key;
      if (restoreFocus) focusWithin(root.querySelector<HTMLElement>(selector) ?? root);
      return;
    }
    const frame = viewport(root);
    const delta = row.getBoundingClientRect().top - frame.top - saved.viewportOffset;
    if (frame.owner) frame.owner.scrollTop += delta;
    else window.scrollBy(0, delta);
    if (restoreFocus) focusWithin(row);
    restored.current = key;
  }, [ready, key, contentKey, selector, attribute, rootRef, visits]);
  useEffect(() => {
    if (!visitId || !ready || restored.current !== key) return;
    const root = rootRef.current;
    if (!root) return;
    const save = (row: HTMLElement, focus: boolean): void => {
      const id = row.getAttribute(attribute);
      if (!id) return;
      visits.set<NavigationViewAnchor>(visitId, `anchor:${slot}`, {
        itemId: id,
        viewportOffset: row.getBoundingClientRect().top - viewport(root).top,
        ...(focus ? { focusId: id } : {}),
      });
    };
    const clicked = (event: MouseEvent): void => {
      const row = (event.target as HTMLElement).closest<HTMLElement>(selector);
      if (row && root.contains(row)) save(row, true);
    };
    const scrolled = (): void => {
      const frame = viewport(root);
      const row = [...root.querySelectorAll<HTMLElement>(selector)].find((node) => {
        const rect = node.getBoundingClientRect();
        return rect.bottom > frame.top && rect.top < frame.bottom;
      });
      if (row) save(row, false);
    };
    root.addEventListener('click', clicked, true);
    const owner = scrollOwner(root);
    (owner ?? window).addEventListener('scroll', scrolled, { passive: true });
    return () => {
      root.removeEventListener('click', clicked, true);
      (owner ?? window).removeEventListener('scroll', scrolled);
    };
  }, [ready, key, contentKey, selector, attribute, rootRef, visits]);
}
