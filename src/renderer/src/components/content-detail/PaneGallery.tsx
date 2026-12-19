import { lazy, Suspense, useMemo } from 'react';
import { useContentMedia } from '../../lib/useContentMedia';
import type { PreviewItem } from './PaneMediaPreview';
import { MediaErrorBoundary } from './ContentMedia';
import type { GalleryPane } from './MediaGallery';

const MediaGallery = lazy(() => import('./MediaGallery'));

/** Keep the carousel stable while the active member's grant changes. */
export function PaneGallery({ item, ...pane }: GalleryPane & { item: PreviewItem }) {
  const { manifest, loading, error } = useContentMedia(item.displayId, item.accountId, item.fileId);
  const selected = useMemo(() => {
    if (loading || error || manifest?.accountId !== item.accountId || manifest.recordId !== item.displayId) return null;
    const file = manifest.attachments.find((a) => a.id === item.fileId);
    return file && (file.url || file.preview === 'unprepared') ? { ...manifest, attachments: [file] } : null;
  }, [manifest, item, loading, error]);
  return (
    <MediaErrorBoundary>
      <Suspense fallback={<p role="status">Loading media viewer…</p>}>
        <MediaGallery manifest={selected} pane={{ ...pane, loading }} />
      </Suspense>
    </MediaErrorBoundary>
  );
}
