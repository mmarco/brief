import { useEffect, type RefObject } from 'react';
import { useConversationMedia } from './useConversationMedia';

/** Lease stills only while the corresponding message attachments intersect the viewport. */
export function useVisibleAttachmentThumbnails(ref: RefObject<HTMLElement>, scope: string, revision: unknown) {
  const { thumbnails, inView } = useConversationMedia(scope);
  useEffect(() => {
    const root = ref.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const visible = new Set<HTMLElement>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        if (entry.isIntersecting) visible.add(node);
        else visible.delete(node);
      }
      inView([...new Set(Array.from(visible, (node) => node.dataset.thumbnailRecord!))]);
    });
    for (const node of root.querySelectorAll<HTMLElement>('[data-thumbnail-record]')) observer.observe(node);
    return () => {
      observer.disconnect();
      inView([]);
    };
  }, [ref, scope, revision, inView]);
  return thumbnails;
}
