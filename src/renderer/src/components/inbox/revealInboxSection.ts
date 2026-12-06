/**
 * A lower Prioritized section that the user just opened from its pinned header (add-inbox-priorities D11): when its
 * first row is not in the pane's visible box, the pane scrolls so that the section's header sits at the top, with its
 * first rows under it. The header is scrolled, not the section: the section has no box of its own
 * (`display: contents`). Focus stays where it is. The scroll is instant under reduced motion and otherwise follows the
 * pane's own scroll behavior. Returns whether it scrolled.
 */
export function revealInboxSection(list: HTMLElement): boolean {
  const pane = list.closest<HTMLElement>('.brief-inbox__prioritized');
  const header = list.closest('section')?.querySelector<HTMLElement>(':scope > .brief-inbox__bucket-head');
  if (!pane || !header) return false;
  const box = pane.getBoundingClientRect();
  // The bottom scroll padding is the height of the pinned headers that cover the pane's lower edge.
  const covered = parseFloat(getComputedStyle(pane).scrollPaddingBottom) || 0;
  const first = (list.querySelector(':scope > li') ?? list).getBoundingClientRect();
  if (first.top >= box.top && first.bottom <= box.bottom - covered) return false;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  // A pinned header is already in view where it sticks, so the browser would not scroll to it. For the one call it is
  // static, so the scroll takes its place in the flow; the browser fixes the target in the call, before any paint. The
  // header sticks again even when the call throws.
  header.style.position = 'static';
  try {
    header.scrollIntoView({ block: 'start', behavior: reduced ? 'instant' : 'auto' });
  } finally {
    header.style.removeProperty('position');
  }
  return true;
}
