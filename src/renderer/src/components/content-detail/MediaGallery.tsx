import { rendererRevealLabel } from '../../lib/platform';
/** Thin data/styling adapter; the libraries own viewer and playback controls. */
import { useEffect, useMemo, useRef, useState } from 'react';
import Lightbox, { type Slide, type FullscreenRef } from 'yet-another-react-lightbox';
import Inline from 'yet-another-react-lightbox/plugins/inline';
import Video from 'yet-another-react-lightbox/plugins/video';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import Captions from 'yet-another-react-lightbox/plugins/captions';
import Counter from 'yet-another-react-lightbox/plugins/counter';
import 'yet-another-react-lightbox/styles.css';
import 'yet-another-react-lightbox/plugins/captions.css';
import 'yet-another-react-lightbox/plugins/counter.css';
import type { ContentMediaManifest, ContentMediaDescriptor } from '../../../../shared/web/contentMedia';
import { useMediaPreparation } from '../../lib/useContentMedia';
import AudioPreview from './AudioPreview';
declare module 'yet-another-react-lightbox' {
  interface SlideTypes {
    waiting: { type: 'waiting' };
    audio: { type: 'audio'; attachment: ContentMediaDescriptor; title: string };
    preview: { type: 'preview'; attachment: ContentMediaDescriptor; title: string };
  }
}
const versionKey = (a: ContentMediaDescriptor): string => a.id + ':' + (a.version ?? a.mimeType);
const plugins = [Inline, Video, Zoom, Fullscreen, Captions, Counter];
const panePlugins = [Inline, Video, Zoom, Captions];
const albumPlugins = [...panePlugins, Counter];
export interface GalleryPane {
  index: number;
  count: number;
  onIndexChange(index: number): void;
  loading?: boolean;
  controller?: React.RefObject<import('yet-another-react-lightbox').ControllerRef>;
}
export default function MediaGallery({
  manifest,
  pane,
}: {
  manifest: ContentMediaManifest | null;
  pane?: GalleryPane;
}): JSX.Element {
  const active = useRef<string | null>(null),
    fullscreen = useRef<FullscreenRef>(null);
  const [, selectionChanged] = useState(0);
  const [pages, setPages] = useState<Record<string, number>>({});
  const [fallbacks, setFallbacks] = useState<Set<string>>(() => new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const files = useMemo(
    () =>
      (manifest?.attachments ?? [])
        .filter(
          (a) =>
            a.kind !== 'pdf' &&
            (a.kind !== 'unsupported' || a.preview === 'unprepared') &&
            (a.url || a.preview === 'unprepared'),
        )
        .flatMap((a) =>
          Array.from({ length: pages[versionKey(a)] ?? 1 }, (_, page) => ({
            attachment: a,
            page,
            key: a.id + ':' + page,
          })),
        ),
    [manifest?.attachments, pages],
  );
  const index = Math.max(
    0,
    files.findIndex((a) => a.key === active.current),
  );
  const selected = files[index],
    normalize = !!selected && fallbacks.has(selected.key + versionKey(selected.attachment));
  const prepared = useMediaPreparation(manifest?.grantId ?? '', selected?.attachment, selected?.page ?? 0, normalize);
  useEffect(() => {
    if (prepared.descriptor?.pages && selected) {
      const id = versionKey(selected.attachment),
        count = prepared.descriptor.pages;
      setPages((previous) => (previous[id] === count ? previous : { ...previous, [id]: count }));
    }
  }, [prepared.descriptor?.pages, selected?.attachment.id, selected?.attachment.version]);
  const slides = useMemo<Slide[]>(
    () =>
      files.map((file, current) => {
        const a = current === index ? (prepared.descriptor ?? file.attachment) : file.attachment;
        const title =
          file.attachment.filename +
          ((pages[versionKey(a)] ?? 1) > 1 ? ` · Image ${file.page + 1} of ${pages[versionKey(a)]}` : '') +
          (a.preview === 'limited' ? ' · Preview resized for display' : '');
        if (!a.url || (file.page > 0 && current !== index))
          return { type: 'preview', attachment: { ...a, url: null }, title };
        if (a.kind === 'audio') return { type: 'audio', attachment: a, title };
        return a.kind === 'video'
          ? { type: 'video', sources: [{ src: a.url, type: a.mimeType! }], title }
          : {
              src: a.url,
              alt: a.filename,
              title,
              ...(a.width && a.height ? { width: a.width, height: a.height } : {}),
            };
      }),
    [files, index, prepared.descriptor, pages],
  );
  const album = pane && pane.count > 1 ? pane : null;
  const presented = useMemo<Slide[]>(() => {
    if (!album) return slides.length || !pane ? slides : [{ type: 'waiting' }];
    return Array.from({ length: album.count }, (_, i) =>
      i === album.index && slides[index] ? slides[index]! : { type: 'waiting' },
    );
  }, [slides, index, album?.index, album?.count, !!pane]);
  const failed = () => {
    if (!selected) return;
    const a = prepared.descriptor ?? selected.attachment;
    if (
      ['audio', 'video'].includes(a.kind) &&
      !fallbacks.has(selected.key + versionKey(selected.attachment)) &&
      a.preview !== 'limited'
    ) {
      setFallbacks((previous) => new Set([...previous, selected.key + versionKey(selected.attachment)]));
      setFailure(null);
    } else setFailure(a.filename);
  };
  return (
    <div
      className="content-media__viewer"
      onErrorCapture={failed}
      onDoubleClickCapture={(event) => {
        if (pane && event.target instanceof HTMLVideoElement) event.preventDefault();
      }}
    >
      <Lightbox
        plugins={!pane ? plugins : presented.length > 1 ? albumPlugins : panePlugins}
        slides={presented}
        index={album?.index ?? index}
        counter={{ separator: pane ? 'of' : '/' }}
        carousel={{ finite: true, preload: 0, ...(pane ? { padding: 0 } : {}) }}
        render={{
          slide: ({ slide, offset }) =>
            slide.type === 'waiting' ? (
              <p role="status">{pane?.loading ? 'Preparing local media…' : 'Media preview unavailable.'}</p>
            ) : slide.type === 'audio' ? (
              offset === 0 ? (
                <AudioPreview
                  url={slide.attachment.url!}
                  mimeType={slide.attachment.mimeType!}
                  label={slide.attachment.filename}
                />
              ) : null
            ) : slide.type === 'preview' ? (
              <p role="status">
                {slide.attachment.preview === 'preparing'
                  ? 'Preparing local preview…'
                  : (slide.attachment.message ?? 'Select this image to prepare its local preview.')}
              </p>
            ) : undefined,
        }}
        zoom={{ maxZoomPixelRatio: 4 }}
        controller={{ aria: true, focus: false, ...(pane?.controller ? { ref: pane.controller } : {}) }}
        fullscreen={{ ref: fullscreen }}
        inline={{
          className: 'content-media__gallery',
          onKeyDownCapture: (event) => {
            if (event.key === 'Escape') fullscreen.current?.exit();
          },
        }}
        video={{
          autoPlay: false,
          ...(pane ? { controlsList: 'nofullscreen nodownload' } : {}),
          preload: 'metadata',
          controls: true,
          playsInline: true,
          disableRemotePlayback: true,
          disablePictureInPicture: true,
        }}
        labels={{
          ...(album ? { Next: 'Next item', Previous: 'Previous item' } : {}),
          Lightbox: 'Local attachment media',
          'Photo gallery': 'Attachment gallery',
        }}
        on={{
          view: ({ index: current }) => {
            if (album) {
              if (current !== album.index) {
                setFailure(null);
                album.onIndexChange(current);
              }
              return;
            }
            const next = files[current]?.key ?? null;
            if (next !== active.current) {
              active.current = next;
              selectionChanged((value) => value + 1);
              setFailure(null);
            }
          },
        }}
      />
      {failure ? (
        <p role="status">
          {failure}: Brief cannot display this file. Use {rendererRevealLabel()} below.
        </p>
      ) : null}
    </div>
  );
}
