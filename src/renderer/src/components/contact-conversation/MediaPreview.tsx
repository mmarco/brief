import { DrilldownLink as Link } from '../NavigationLink.js';
import type { AttachmentDescriptor, AttachmentFacts } from '../../../../shared/web/sourceRetrieval.js';
import type { Thumbnail } from '../../lib/useConversationMedia.js';
import { Button } from '../ui/button';
import { Icon } from '../ui/Icon.js';
import { attachmentSummary } from './format.js';

const SHOWN = 4;
const visual = (a: AttachmentDescriptor): boolean => a.kind === 'image' || a.kind === 'sticker';
const size = (bytes: number | null): string | null =>
  bytes === null
    ? null
    : bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 ** 2
        ? `${Math.round(bytes / 1024)} KB`
        : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
const baseName = (name: string): string => name.replaceAll('\\', '/').split('/').at(-1)!.trim();
const isSvg = (a: AttachmentDescriptor): boolean => a.mimeType === 'image/svg+xml' || /\.svg$/i.test(a.filename ?? '');
/**
 * Which thumbnail belongs to which image tile. The lease skips images it cannot
 * make a still of (an SVG, a fifth image), so position means nothing: a tile
 * takes the thumbnail with its file name; a tile without a name takes the next
 * unclaimed one, unless it is an SVG, which never has one.
 */
export function pairThumbnails(
  images: readonly AttachmentDescriptor[],
  thumbnails: readonly Thumbnail[] | undefined,
): Array<Thumbnail | undefined> {
  const left = [...(thumbnails ?? [])];
  const take = (at: number): Thumbnail | undefined => (at < 0 ? undefined : left.splice(at, 1)[0]);
  const named = images.map((a) =>
    a.filename ? take(left.findIndex((t) => t.filename === baseName(a.filename!))) : undefined,
  );
  return images.map((a, i) => named[i] ?? (!a.filename && !isSvg(a) ? take(0) : undefined));
}
const typeName = (a: AttachmentDescriptor): string =>
  a.mimeType?.split('/')[1]?.split(';')[0]?.toUpperCase() ?? a.filename?.split('.').at(-1)?.toUpperCase() ?? 'File';

/**
 * A record's attachments inside its bubble (D106). Images show their prepared
 * thumbnail when one is ready, else a labelled tile; videos, voice notes and
 * files are tiles. Every tile opens the record, where the reader shows the
 * media; nothing plays, fetches or downloads here.
 */
export function MediaPreview({
  facts,
  downloads,
  onDownload,
  thumbnails,
  href,
  onOpen,
}: {
  facts: AttachmentFacts;
  downloads?: { id: string; filename: string }[] | undefined;
  onDownload?: (id: string) => void;
  thumbnails: readonly Thumbnail[] | undefined;
  href: string;
  onOpen: () => void;
}): JSX.Element | null {
  if (!facts.attachments.length)
    return facts.coverage === 'unknown' ? (
      <p className="contact-conversation__coverage">Attachments may not all be listed.</p>
    ) : null;
  const images = facts.attachments.filter(visual);
  const others = facts.attachments.filter((a) => !visual(a));
  const waiting = facts.attachments.filter((a) => a.availability === 'not-downloaded');
  const paired = pairThumbnails(images, thumbnails);
  const tile = (a: AttachmentDescriptor, index: number, extra: number) => {
    const thumb = paired[index];
    const name = a.filename ?? (a.kind === 'sticker' ? 'Sticker' : 'Photo');
    const label =
      a.availability === 'not-downloaded'
        ? `${name}, not downloaded`
        : a.availability === 'unavailable'
          ? `${name}, unavailable`
          : name;
    return (
      <Link
        key={`i${index}`}
        to={href}
        onClick={onOpen}
        className="contact-conversation__tile contact-conversation__tile--image"
        aria-label={extra ? `${label} and ${extra} more` : label}
      >
        {thumb?.url ? (
          <img src={thumb.url} alt="" loading="lazy" decoding="async" />
        ) : (
          <Icon name={a.availability === 'unavailable' ? 'hide_image' : 'image'} size={20} />
        )}
        {extra ? (
          <span className="contact-conversation__more-count" aria-hidden="true">
            +{extra}
          </span>
        ) : null}
      </Link>
    );
  };
  return (
    <div className="contact-conversation__media">
      {waiting.length === facts.attachments.length ? (
        <Link to={href} onClick={onOpen} className="contact-conversation__tile contact-conversation__tile--waiting">
          <Icon name="download" size={20} />
          <span>
            <strong>{attachmentSummary({ coverage: facts.coverage, attachments: waiting })} not downloaded</strong>
          </span>
        </Link>
      ) : (
        <>
          {images.length ? (
            <div className={`contact-conversation__grid contact-conversation__grid--${Math.min(images.length, SHOWN)}`}>
              {images.slice(0, SHOWN).map((a, i) => tile(a, i, i === SHOWN - 1 ? images.length - SHOWN : 0))}
            </div>
          ) : null}
          {others.map((a, i) =>
            a.kind === 'video' || a.kind === 'audio' ? (
              <Link
                key={`m${i}`}
                to={href}
                onClick={onOpen}
                className={`contact-conversation__tile contact-conversation__tile--${a.kind}`}
                aria-label={`${a.kind === 'video' ? 'Video' : 'Voice note'}${a.filename ? `, ${a.filename}` : ''}${a.availability === 'available' ? '' : a.availability === 'not-downloaded' ? ', not downloaded' : ', unavailable'}`}
              >
                <Icon name={a.kind === 'video' ? 'play_circle' : 'mic'} size={22} />
                <span>{a.kind === 'video' ? 'Video' : 'Voice note'}</span>
              </Link>
            ) : (
              <Link key={`f${i}`} to={href} onClick={onOpen} className="contact-conversation__file">
                <Icon name="description" size={20} />
                <span>
                  <strong>{a.filename ?? 'File'}</strong>
                  <span>
                    {[
                      typeName(a),
                      size(a.declaredSize),
                      a.availability === 'not-downloaded'
                        ? 'not downloaded'
                        : a.availability === 'unavailable'
                          ? 'unavailable'
                          : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </Link>
            ),
          )}
        </>
      )}
      {downloads?.map((file) => (
        <Button
          key={file.id}
          variant="secondary"
          size="compact"
          aria-label={`Download ${file.filename}`}
          onClick={() => onDownload?.(file.id)}
        >
          Download {file.filename}
        </Button>
      ))}
      {facts.coverage === 'unknown' ? (
        <p className="contact-conversation__coverage">Attachments may not all be listed.</p>
      ) : null}
    </div>
  );
}
