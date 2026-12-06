/** Ephemeral image decoder transport, isolated from local attachment media. */
import type { Protocol, OnBeforeRequestListenerDetails, WebContents, WebFrameMain } from 'electron';
import { isTrustedSender, type SenderCheck } from '../ipc/registry';
import { DRIVE_PREVIEW_SCHEME, type DrivePreviewStore } from './googleDrivePreview';
import { mediaFrameTreeIsTrusted } from '../media/frameTree';
const owner = (contents: WebContents, frame: WebFrameMain) => ({
  window: contents.id,
  frame: `${frame.processId}:${frame.routingId}`,
});

export function registerDrivePreviewScheme(protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: DRIVE_PREVIEW_SCHEME, privileges: { standard: true, secure: true } },
  ]);
}
export function drivePreviewAllowed(
  details: Pick<OnBeforeRequestListenerDetails, 'frame' | 'webContents' | 'url' | 'resourceType'>,
  store: DrivePreviewStore,
  check: SenderCheck,
): boolean {
  const { frame, webContents } = details;
  try {
    return (
      details.resourceType === 'image' &&
      !!frame &&
      !!webContents &&
      mediaFrameTreeIsTrusted(webContents) &&
      isTrustedSender({ sender: webContents, senderFrame: frame }, check) &&
      store.allowed(owner(webContents, frame), details.url)
    );
  } catch {
    return false;
  }
}
export function drivePreviewResponse(store: DrivePreviewStore, request: Request): Response {
  const denied = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  if (request.method !== 'GET') return denied(405);
  const resource = store.resource(request.url);
  if (!resource) return denied(403);
  return new Response(Buffer.from(resource.bytes), {
    status: 200,
    headers: {
      'Content-Type': resource.mimeType,
      'Content-Length': String(resource.bytes.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
