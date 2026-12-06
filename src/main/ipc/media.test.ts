import { allowEmailFrame, forgetEmailFrames } from '../media/frameTree';
import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron';
import type { ContentMedia } from '../media/contentMedia';
import { createMediaIpc } from './media';
it('binds a live issuing frame and releases grants on document navigation and window destruction', async () => {
  const frame = {
    processId: 1,
    routingId: 2,
    parent: null,
    url: 'file:///app/index.html',
    frames: [],
  } as unknown as WebFrameMain;
  const contents = Object.assign(new EventEmitter(), {
    id: 7,
    mainFrame: frame,
    isDestroyed: () => false,
  }) as unknown as WebContents;
  let alive: () => boolean = () => false;
  const media = {
    prepare: vi.fn(async (_owner, _record, check) => {
      alive = check;
      return null;
    }),
    release: vi.fn(),
    releaseWindow: vi.fn(),
  } as unknown as ContentMedia;
  const handlers = createMediaIpc(media, { isBriefWindow: (c) => c.id === 7, rendererUrl: () => frame.url });
  const event = { sender: contents, senderFrame: frame } as IpcMainInvokeEvent;
  await handlers.contentMedia(event, 'stored-id');
  await handlers.contentMedia(event, 'another-id');
  expect(media.prepare).toHaveBeenCalledWith(
    { window: 7, frame: '1:2' },
    'stored-id',
    expect.any(Function),
    undefined,
    undefined,
    'reader',
  );
  // Only the retained-record detail owner (the Content page) declares itself; nothing else gets retained media.
  await handlers.contentMedia(event, 'retained-id', undefined, undefined, 'retained-detail');
  expect(media.prepare).toHaveBeenLastCalledWith(
    { window: 7, frame: '1:2' },
    'retained-id',
    expect.any(Function),
    undefined,
    undefined,
    'retained-reader',
  );
  expect(alive()).toBe(true);
  (contents as unknown as EventEmitter).emit('did-start-navigation', {}, 'file:///app/index.html#route', true, true);
  expect(media.releaseWindow).not.toHaveBeenCalled();
  (contents as unknown as EventEmitter).emit('did-start-navigation', {}, 'https://other.invalid', false, true);
  expect(media.releaseWindow).toHaveBeenCalledTimes(1);
  Reflect.set(frame, 'routingId', 3);
  expect(alive()).toBe(false);
  void handlers.releaseContentMedia(event, 'grant');
  expect(media.release).toHaveBeenCalledWith({ window: 7, frame: '1:3' }, 'grant');
  // A direct child named as one of this window's email frames keeps the media (native-email-rendering D5).
  allowEmailFrame(7, 'brief-email-test');
  (contents as unknown as EventEmitter).emit(
    'frame-created',
    {},
    { frame: { parent: frame, name: 'brief-email-test' } },
  );
  expect(media.releaseWindow).toHaveBeenCalledTimes(1);
  forgetEmailFrames(7);
  // Any other child frame releases the window's media at once.
  (contents as unknown as EventEmitter).emit('frame-created', {}, { frame: { parent: frame } });
  expect(media.releaseWindow).toHaveBeenCalledTimes(2);
  (contents as unknown as EventEmitter).emit('destroyed');
  expect(media.releaseWindow).toHaveBeenCalledTimes(3);
});
it('leases conversation thumbnails for the issuing frame only, and refuses a foreign or missing frame (D106)', async () => {
  const frame = {
    processId: 1,
    routingId: 2,
    parent: null,
    url: 'file:///app/index.html',
    frames: [],
  } as unknown as WebFrameMain;
  const contents = Object.assign(new EventEmitter(), {
    id: 7,
    mainFrame: frame,
    isDestroyed: () => false,
  }) as unknown as WebContents;
  let alive: () => boolean = () => false;
  const media = {
    previewLease: vi.fn(async (_owner, _ids, check) => {
      alive = check;
      return [];
    }),
    release: vi.fn(),
    releaseWindow: vi.fn(),
  } as unknown as ContentMedia;
  const handlers = createMediaIpc(media, { isBriefWindow: (c) => c.id === 7, rendererUrl: () => frame.url });
  expect(
    await handlers.contactMediaPreviews({ sender: contents, senderFrame: null } as unknown as IpcMainInvokeEvent, [
      'r1',
    ]),
  ).toEqual([]);
  expect(media.previewLease).not.toHaveBeenCalled();
  await handlers.contactMediaPreviews({ sender: contents, senderFrame: frame } as IpcMainInvokeEvent, ['r1', 'r2']);
  expect(media.previewLease).toHaveBeenCalledWith({ window: 7, frame: '1:2' }, ['r1', 'r2'], expect.any(Function));
  expect(alive()).toBe(true);
  const foreign = Object.assign(new EventEmitter(), {
    id: 8,
    mainFrame: frame,
    isDestroyed: () => false,
  }) as unknown as WebContents;
  await handlers.contactMediaPreviews({ sender: foreign, senderFrame: frame } as IpcMainInvokeEvent, ['r1']);
  expect(alive()).toBe(false);
  (contents as unknown as EventEmitter).emit('destroyed');
  expect(media.releaseWindow).toHaveBeenCalledWith(7);
});
