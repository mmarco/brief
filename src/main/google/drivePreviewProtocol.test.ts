import { it, expect } from 'vitest';
import type { WebContents, WebFrameMain, OnBeforeRequestListenerDetails } from 'electron';
import { drivePreviewAllowed, drivePreviewResponse } from './drivePreviewProtocol';
import type { DrivePreviewStore } from './googleDrivePreview';

it('serves only an owned trusted image request, with no-store response', async () => {
  const frame = {
    parent: null,
    url: 'file:///app/index.html#/content/file',
    processId: 3,
    routingId: 4,
    frames: [],
  } as unknown as WebFrameMain;
  const contents = { id: 1, mainFrame: frame } as WebContents;
  const url = `brief-drive-preview://image/${'a'.repeat(64)}`;
  const request = { frame, webContents: contents, url, resourceType: 'image' } as Pick<
    OnBeforeRequestListenerDetails,
    'frame' | 'webContents' | 'url' | 'resourceType'
  >;
  const store = {
    allowed: (owner: { window: number; frame: string }, want: string) =>
      owner.window === 1 && owner.frame === '3:4' && want === url,
    resource: (want: string) => (want === url ? { bytes: Uint8Array.of(1, 2, 3), mimeType: 'image/png' } : null),
  } as DrivePreviewStore;
  const check = { rendererUrl: () => 'file:///app/index.html', isBriefWindow: (c: WebContents) => c.id === 1 };
  expect(drivePreviewAllowed(request, store, check)).toBe(true);
  expect(drivePreviewAllowed({ ...request, resourceType: 'xhr' }, store, check)).toBe(false);
  expect(drivePreviewAllowed({ ...request, frame: { ...frame, parent: frame } as WebFrameMain }, store, check)).toBe(
    false,
  );
  expect(drivePreviewAllowed({ ...request, url: url + '?x=1' }, store, check)).toBe(false);
  const response = drivePreviewResponse(store, new Request(url));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3));
  expect(drivePreviewResponse(store, new Request(url, { method: 'POST' })).status).toBe(405);
});
