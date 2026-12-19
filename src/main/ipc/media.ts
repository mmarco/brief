import type { ContentMedia } from '../media/contentMedia';
import { mediaOwner, mediaFrameTreeIsTrusted } from '../media/sourceMediaProtocol';
import { isEmailFrameName } from '../media/frameTree';
import { isTrustedSender, type DomainHandlers, type Impl, type SenderCheck } from './registry';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type MediaRequest = keyof ReturnType<typeof createMediaIpc>;

export function createMediaAuthority(media: ContentMedia, check: SenderCheck) {
  const watched = new Set<number>();
  /** The owner of a media request, with its window watched for release, and whether its frame is still the trusted one. */
  function authority(
    event: Parameters<Impl<'contentMedia'>>[0],
  ): { owner: ReturnType<typeof mediaOwner>; alive: () => boolean } | null {
    const frame = event.senderFrame;
    if (!frame) return null;
    const owner = mediaOwner(event.sender, frame);
    if (!watched.has(owner.window)) {
      watched.add(owner.window);
      event.sender.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) media.releaseWindow(owner.window);
      });
      // Any child frame releases the window's media at once, except a direct child named as one of its email frames
      // (native-email-rendering D5); mediaFrameTreeIsTrusted still checks that frame on every request and `alive`.
      event.sender.on('frame-created', (_event, details) => {
        const frame = details.frame;
        if (frame?.parent === null) return;
        if (frame?.parent?.parent === null && isEmailFrameName(owner.window, frame.name)) return;
        media.releaseWindow(owner.window);
      });
      event.sender.once('destroyed', () => {
        media.releaseWindow(owner.window);
        watched.delete(owner.window);
      });
    }
    return {
      owner,
      alive: () => {
        try {
          return (
            !event.sender.isDestroyed() &&
            mediaFrameTreeIsTrusted(event.sender) &&
            isTrustedSender(event, check) &&
            mediaOwner(event.sender, event.sender.mainFrame).frame === owner.frame
          );
        } catch {
          return false;
        }
      },
    };
  }
  return authority;
}
export function createMediaIpc(
  media: ContentMedia,
  check: SenderCheck,
  authority = createMediaAuthority(media, check),
) {
  return {
    contentMedia: (event, id, currentGrantId?, requestId?, scope?) => {
      const held = authority(event);
      // Only the retained-record detail owner may show a retained Deleted at source record's held copies.
      const purpose = scope === 'retained-detail' ? 'retained-reader' : 'reader';
      return held ? media.prepare(held.owner, id, held.alive, currentGrantId, requestId, purpose) : null;
    },
    contactMediaPreviews: (event, recordIds) => {
      const held = authority(event);
      return held ? media.previewLease(held.owner, recordIds, held.alive) : [];
    },
    prepareContentMedia: (event, request) =>
      event.senderFrame ? media.prepareFile(mediaOwner(event.sender, event.senderFrame), request) : null,
    openContentPdf: (event, grantId, fileId) =>
      event.senderFrame ? media.openPdf(mediaOwner(event.sender, event.senderFrame), grantId, fileId) : false,
    releaseContentMedia: (event, grant) => {
      if (event.senderFrame) media.release(mediaOwner(event.sender, event.senderFrame), grant);
    },
  } satisfies DomainHandlers;
}
