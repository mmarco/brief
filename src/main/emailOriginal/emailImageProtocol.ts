/**
 * The `brief-email-image:` transport and the email frame's request guards (native-email-rendering D3, D5). Composed
 * into the default session's one `onBeforeRequest` listener (installMediaProtocol): Electron keeps a single listener
 * per session event, so a second registration would silently replace the media and Drive preview guards.
 */
import type { OnBeforeRequestListenerDetails, Protocol } from 'electron';
import { isTrustedSender, type SenderCheck } from '../ipc/registry';
import { EMAIL_FRAME_URL, isEmailFrame } from '../media/frameTree';
import { EMAIL_IMAGE_SCHEME, type EmailImages } from './emailImages';

export function registerEmailImageScheme(protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>): void {
  protocol.registerSchemesAsPrivileged([{ scheme: EMAIL_IMAGE_SCHEME, privileges: { standard: true, secure: true } }]);
}

type RequestDetails = Pick<OnBeforeRequestListenerDetails, 'frame' | 'webContents' | 'url' | 'resourceType'>;

/** An image request from an email frame inside a trusted Brief window, for a slot of a grant that window holds. */
export function emailImageRequestAllowed(details: RequestDetails, images: EmailImages, check: SenderCheck): boolean {
  const { frame, webContents } = details;
  try {
    const parent = frame?.parent;
    return (
      details.resourceType === 'image' &&
      !!frame &&
      !!parent &&
      !!webContents &&
      frame.url === EMAIL_FRAME_URL &&
      parent.parent === null &&
      isEmailFrame(webContents, frame) &&
      isTrustedSender({ sender: webContents, senderFrame: parent }, check) &&
      images.allowed(webContents.id, details.url)
    );
  } catch {
    return false;
  }
}

/** A web request a child frame of a Brief window makes: never allowed (the frame CSP refuses it first). */
export function isChildFrameWebRequest(details: RequestDetails, check: SenderCheck): boolean {
  try {
    return (
      !!details.frame &&
      details.frame.parent !== null &&
      !!details.webContents &&
      check.isBriefWindow(details.webContents)
    );
  } catch {
    return true;
  }
}
