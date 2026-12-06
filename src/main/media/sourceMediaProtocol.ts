/** Local decoder transport. Presentation and playback belong to the viewer library. */
import { Readable } from 'node:stream';
import type { Session, Protocol, WebFrameMain, WebContents, OnBeforeRequestListenerDetails } from 'electron';
import { isTrustedSender, type SenderCheck } from '../ipc/registry';
import { MEDIA_SCHEME, type ContentMedia, type MediaOwner } from './contentMedia';
import { DRIVE_PREVIEW_SCHEME, type DrivePreviewStore } from '../google/googleDrivePreview';
import { drivePreviewAllowed, drivePreviewResponse } from '../google/drivePreviewProtocol';
import { mediaFrameTreeIsTrusted } from './frameTree';
import { EMAIL_IMAGE_SCHEME, type EmailImages } from '../emailOriginal/emailImages';
import { emailImageRequestAllowed, isChildFrameWebRequest } from '../emailOriginal/emailImageProtocol';
import { EMOJI_SCHEME } from '../../shared/web/sourceEmoji';
import { emojiRequestAllowed, type EmojiImages } from './emojiProtocol';

export const mediaOwner = (contents: WebContents, frame: WebFrameMain): MediaOwner => ({
  window: contents.id,
  frame: `${frame.processId}:${frame.routingId}`,
});

export function registerMediaScheme(protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  ]);
}
export function mediaRange(
  value: string | null,
  size: number,
): { start: number; end: number; partial: boolean } | null {
  if (!value) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  if ((match[1] && !Number.isSafeInteger(Number(match[1]))) || (match[2] && !Number.isSafeInteger(Number(match[2]))))
    return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] ? (match[2] ? Math.min(size - 1, Number(match[2])) : size - 1) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start ||
    (!match[1] && Number(match[2]) <= 0)
  )
    return null;
  return { start, end, partial: true };
}

export async function mediaResponse(media: Pick<ContentMedia, 'open'>, request: Request): Promise<Response> {
  const denied = (status: number): Response => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!['GET', 'HEAD'].includes(request.method)) return denied(405);
  try {
    const opened = await media.open(request.url);
    if (!opened) return denied(403);
    const { file, identity, mimeType, signal } = opened;
    const range = mediaRange(request.headers.get('range'), identity.size);
    const headers = new Headers({
      'Content-Type': mimeType,
      'Cache-Control': 'no-store',
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
    });
    if (!range) {
      await file.close();
      headers.set('Content-Range', `bytes */${identity.size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Length', String(Math.max(0, range.end - range.start + 1)));
    if (range.partial) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${identity.size}`);
    if (request.method === 'HEAD' || identity.size === 0) {
      await file.close();
      return new Response(null, { status: range.partial ? 206 : 200, headers });
    }
    if (signal.aborted || request.signal.aborted) {
      await file.close();
      return denied(403);
    }
    const stream = file.createReadStream({
      start: range.start,
      end: range.end,
      highWaterMark: 64 * 1024,
      autoClose: true,
    });
    const abort = (): void => {
      stream.destroy(new Error('media-released'));
    };
    signal.addEventListener('abort', abort, { once: true });
    request.signal.addEventListener('abort', abort, { once: true });
    stream.once('close', () => {
      signal.removeEventListener('abort', abort);
      request.signal.removeEventListener('abort', abort);
    });
    return new Response(
      Readable.toWeb(stream, {
        strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
      }) as ReadableStream<Uint8Array>,
      { status: range.partial ? 206 : 200, headers },
    );
  } catch {
    return denied(403);
  }
}

/** Decoder requests alone may use an active reader capability (frame rule: ./frameTree). */
export { mediaFrameTreeIsTrusted };

export function isMediaRequestAllowed(
  details: Pick<OnBeforeRequestListenerDetails, 'frame' | 'webContents' | 'url' | 'resourceType'>,
  media: Pick<ContentMedia, 'allowed'>,
  check: SenderCheck,
): boolean {
  const { frame, webContents } = details;
  try {
    return (
      ['image', 'media'].includes(details.resourceType) &&
      !!frame &&
      !!webContents &&
      mediaFrameTreeIsTrusted(webContents) &&
      isTrustedSender({ sender: webContents, senderFrame: frame }, check) &&
      media.allowed(mediaOwner(webContents, frame), details.url)
    );
  } catch {
    return false;
  }
}

/**
 * The one listener for this session event; compose additional guards here. With the email original view
 * (native-email-rendering D3, D5) it also serves `brief-email-image:` to email frames and cancels every web request a
 * child frame of a Brief window makes.
 */
export function installMediaProtocol(
  session: Session,
  media: ContentMedia,
  check: SenderCheck,
  drive?: DrivePreviewStore,
  email?: EmailImages,
  emoji?: EmojiImages,
): void {
  session.webRequest.onBeforeRequest(
    {
      urls: [
        `${MEDIA_SCHEME}://*/*`,
        ...(drive ? [`${DRIVE_PREVIEW_SCHEME}://*/*`] : []),
        ...(email ? [`${EMAIL_IMAGE_SCHEME}://*/*`, 'http://*/*', 'https://*/*'] : []),
        ...(emoji ? [`${EMOJI_SCHEME}://*/*`] : []),
      ],
    },
    (details, callback) => {
      if (details.url.startsWith(`${EMAIL_IMAGE_SCHEME}:`)) {
        callback({ cancel: !email || !emailImageRequestAllowed(details, email, check) });
        return;
      }
      // Saved custom emoji (add-slack-custom-emoji-images D4): images only, to the top frame of a trusted window.
      if (details.url.startsWith(`${EMOJI_SCHEME}:`)) {
        callback({ cancel: !emoji || !emojiRequestAllowed(details, check) });
        return;
      }
      if (/^https?:/i.test(details.url)) {
        callback({ cancel: isChildFrameWebRequest(details, check) });
        return;
      }
      callback({
        cancel: details.url.startsWith(`${DRIVE_PREVIEW_SCHEME}:`)
          ? !drive || !drivePreviewAllowed(details, drive, check)
          : !isMediaRequestAllowed(details, media, check),
      });
    },
  );
  session.protocol.handle(MEDIA_SCHEME, (request) => mediaResponse(media, request));
  if (drive) session.protocol.handle(DRIVE_PREVIEW_SCHEME, (request) => drivePreviewResponse(drive, request));
  if (email) session.protocol.handle(EMAIL_IMAGE_SCHEME, (request) => email.respond(request));
  if (emoji) session.protocol.handle(EMOJI_SCHEME, (request) => emoji.respond(request));
}
