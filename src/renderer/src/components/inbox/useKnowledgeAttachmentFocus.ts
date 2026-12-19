import { useEffect, type RefObject } from 'react';

/** Focus the exact stored file after the shared source reader mounts its message. */
export function useKnowledgeAttachmentFocus(
  hostRef: RefObject<HTMLDivElement>,
  attachmentId: string | null,
  passive = false,
): void {
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !attachmentId) return;
    let focused = false;
    const focusExactRow = (): void => {
      if (focused) return;
      const row = [...host.querySelectorAll<HTMLLIElement>('li[data-attachment-id]')].find(
        (candidate) => candidate.dataset.attachmentId === attachmentId,
      );
      if (!row) return;
      focused = true;
      observer.disconnect();
      row.scrollIntoView({ block: 'nearest' });
      row.dataset.knowledgeOrigin = 'true';
      if (!passive) row.focus({ preventScroll: true });
    };
    const observer = new MutationObserver(focusExactRow);
    observer.observe(host, { childList: true, subtree: true });
    focusExactRow();
    return () => observer.disconnect();
  }, [hostRef, attachmentId, passive]);
}
