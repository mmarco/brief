import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import { resolve } from 'node:path';
import type { BrowserWindow, OnBeforeRequestListenerDetails } from 'electron';
const mocks = vi.hoisted(() => ({
  created: vi.fn(),
  views: vi.fn(),
  sessions: vi.fn(),
  read: vi.fn(),
  load: vi.fn(),
  lstat: vi.fn(),
}));
vi.mock('../../../pdfjs-assets.lock.json', async () => {
  const { createHash } = await import('node:crypto');
  return { default: { files: { 'web/viewer.html': createHash('sha256').update('<html/>').digest('hex') } } };
});
vi.mock('node:fs/promises', () => ({
  lstat: (path: string) => mocks.lstat(path),
  open: async () => ({
    stat: async () => ({ isFile: () => true, size: 7 }),
    readFile: () => mocks.read(),
    close: async () => {},
  }),
}));
vi.mock('./media-memory', () => ({
  MediaMemoryMonitor: class {
    start() {}
    stop() {}
  },
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const contents = () =>
    Object.assign(new EventEmitter(), {
      mainFrame: { frames: [] },
      getOSProcessId: () => 1,
      setWindowOpenHandler: vi.fn(),
      executeJavaScript: vi.fn(),
      loadURL: (url: string) => mocks.load(url),
      isDestroyed: () => false,
      close: vi.fn(),
    });
  class Window extends EventEmitter {
    destroyed = false;
    show = vi.fn();
    focus = vi.fn();
    getContentBounds = () => ({ x: 0, y: 0, width: 800, height: 600 });
    contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { frames: [] },
      getOSProcessId: () => mocks.created.mock.calls.length,
      getZoomFactor: vi.fn().mockReturnValue(1),
      focus: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      executeJavaScript: vi.fn(),
    });
    constructor() {
      super();
      mocks.created(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      if (!this.destroyed) {
        this.destroyed = true;
        this.emit('closed');
      }
    }
    loadURL(url: string) {
      return mocks.load(url);
    }
  }
  class View {
    webContents = contents();
    setBounds = vi.fn();
    setVisible = vi.fn();
    constructor() {
      mocks.views(this);
    }
  }
  return {
    BrowserWindow: Window,
    WebContentsView: View,
    session: {
      fromPartition: () => {
        const dedicated = Object.assign(new EventEmitter(), {
          setPermissionRequestHandler: vi.fn(),
          setPermissionCheckHandler: vi.fn(),
          webRequest: { onBeforeRequest: vi.fn() },
          protocol: { handle: vi.fn(), unhandle: vi.fn() },
          clearStorageData: async () => {},
        });
        mocks.sessions(dedicated);
        return dedicated;
      },
    },
    shell: { openExternal: vi.fn() },
  };
});

import { PdfViewer, pdfRequestPath, pdfDocumentRequester } from './pdf-viewer';
it('has only exact local capability paths and denies aliases, source paths and foreign document requests', () => {
  const cap = 'a'.repeat(64),
    url = `brief-pdf://${cap}/document`;
  expect(pdfRequestPath(url, cap)).toBe('document');
  for (const bad of [
    url + '?file=/private/file',
    url + '#fragment',
    url.replace(cap, 'b'.repeat(64)),
    `brief-pdf://${cap}/web/../document`,
    `brief-pdf://${cap}/%64ocument`,
    `file:///private/file.pdf`,
    `brief-pdf://${cap}//document`,
  ])
    expect(pdfRequestPath(bad, cap)).toBeNull();
  const viewer = `brief-pdf://${cap}/web/viewer.html?file=${encodeURIComponent(url)}`;
  const frame = { parent: null, url: viewer, frames: [] as unknown[] },
    contents = { mainFrame: frame };
  const window = { webContents: contents } as unknown as BrowserWindow;
  const request = { frame, webContents: contents, resourceType: 'xhr' } as unknown as OnBeforeRequestListenerDetails;
  expect(pdfDocumentRequester(request, window, viewer)).toBe(true);
  for (const denied of [
    { ...request, frame: undefined },
    { ...request, webContents: undefined },
    { ...request, resourceType: 'subFrame' },
    { ...request, frame: { ...frame, parent: frame } },
    { ...request, webContents: { mainFrame: frame } },
    { ...request, frame: { ...frame, url: 'file:///app/index.html' } },
  ])
    expect(pdfDocumentRequester(denied as OnBeforeRequestListenerDetails, window, viewer)).toBe(false);
  frame.frames.push({});
  expect(pdfDocumentRequester(request, window, viewer)).toBe(false);
});

beforeEach(() => {
  vi.useFakeTimers();
  mocks.created.mockClear();
  mocks.views.mockClear();
  mocks.sessions.mockClear();
  mocks.read.mockReset().mockResolvedValue(Buffer.from('<html/>'));
  mocks.load.mockReset().mockResolvedValue(undefined);
  mocks.lstat.mockReset().mockResolvedValue({ isSymbolicLink: () => false });
});
afterEach(() => {
  vi.useRealTimers();
});
function deferredAsset() {
  let release!: (bytes: Buffer) => void;
  mocks.read.mockImplementationOnce(
    () =>
      new Promise<Buffer>((resolve) => {
        release = resolve;
      }),
  );
  return async () => {
    await vi.waitFor(() => expect(mocks.read).toHaveBeenCalled());
    return () => release(Buffer.from('<html/>'));
  };
}
const pdfDocument = (signal: AbortSignal) => ({
  id: 'owned-document',
  filename: 'owned.pdf',
  signal,
  open: async () => null,
});
it('coalesces concurrent opens through asset validation and keeps the single PDF renderer tracked', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host'),
    document = pdfDocument(new AbortController().signal);
  const wait = deferredAsset();
  try {
    const first = viewer.open(document),
      second = viewer.open(document),
      release = await wait();
    expect(mocks.created).not.toHaveBeenCalled();
    release();
    await Promise.all([first, second]);
    expect(mocks.created).toHaveBeenCalledTimes(1);
    expect(viewer.ownedPids).toEqual([1]);
    await viewer.open(document);
    expect(mocks.created).toHaveBeenCalledTimes(1);
    expect(mocks.created.mock.calls[0]![0].focus).toHaveBeenCalledOnce();
  } finally {
    viewer.stop();
  }
  expect(viewer.ownedPids).toEqual([]);
});
it.each(['release', 'stop'] as const)(
  'creates no late PDF window when %s occurs during asset validation',
  async (action) => {
    const viewer = new PdfViewer('/owned/assets', '/owned/host'),
      abort = new AbortController(),
      wait = deferredAsset();
    const opening = viewer.open(pdfDocument(abort.signal)),
      release = await wait();
    if (action === 'release') abort.abort();
    else viewer.stop();
    release();
    await opening;
    expect(mocks.created).not.toHaveBeenCalled();
    expect(viewer.ownedPids).toEqual([]);
    viewer.stop();
  },
);
it('retires a failed in-flight open so the same live document can be retried', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host'),
    document = pdfDocument(new AbortController().signal);
  mocks.read.mockRejectedValueOnce(Error('owned asset unavailable'));
  try {
    await expect(viewer.open(document)).rejects.toThrow('owned asset unavailable');
    await viewer.open(document);
    expect(mocks.created).toHaveBeenCalledTimes(1);
    expect(viewer.ownedPids).toEqual([1]);
  } finally {
    viewer.stop();
  }
});
it('closes and untracks a PDF renderer that never finishes loading', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  try {
    await viewer.open(pdfDocument(new AbortController().signal));
    const window = mocks.created.mock.calls[0]![0] as BrowserWindow;
    vi.advanceTimersByTime(29_999);
    expect(window.isDestroyed()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(window.isDestroyed()).toBe(true);
    expect(viewer.ownedPids).toEqual([]);
  } finally {
    viewer.stop();
  }
});
it('pauses loading only for the owned password prompt, rearms on close and clears on completion', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  try {
    await viewer.open(pdfDocument(new AbortController().signal));
    const window = mocks.created.mock.calls[0]![0] as BrowserWindow;
    const host = (mocks.load.mock.calls[0]![0] as string).split('/web/')[0] + '/web/brief-host.js';
    const message = (value: string, sourceId = host) =>
      window.webContents.emit('console-message', { sourceId, message: value });
    vi.advanceTimersByTime(10_000);
    message('brief-pdf:password-open');
    vi.advanceTimersByTime(60_000);
    expect(window.isDestroyed()).toBe(false);
    message('brief-pdf:password-closed');
    vi.advanceTimersByTime(29_999);
    expect(window.isDestroyed()).toBe(false);
    message('brief-pdf:complete', 'file:///untrusted.js');
    vi.advanceTimersByTime(1);
    expect(window.isDestroyed()).toBe(true);
    expect(viewer.ownedPids).toEqual([]);
    await viewer.open(pdfDocument(new AbortController().signal));
    const completed = mocks.created.mock.calls[1]![0] as BrowserWindow;
    const completedHost = (mocks.load.mock.calls[1]![0] as string).split('/web/')[0] + '/web/brief-host.js';
    completed.webContents.emit('console-message', { sourceId: completedHost, message: 'brief-pdf:complete' });
    completed.webContents.emit('console-message', { sourceId: completedHost, message: 'brief-pdf:password-closed' });
    vi.advanceTimersByTime(60_000);
    expect(completed.isDestroyed()).toBe(false);
  } finally {
    viewer.stop();
  }
});
it('refuses a tampered viewer asset and a symlink before creating a renderer', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host'),
    document = pdfDocument(new AbortController().signal);
  try {
    mocks.read.mockResolvedValueOnce(Buffer.from('tampered'));
    await expect(viewer.open(document)).rejects.toThrow('pdf-assets-unavailable');
    expect(mocks.created).not.toHaveBeenCalled();
    mocks.read.mockClear();
    mocks.lstat.mockImplementation(async (path: string) => ({
      isSymbolicLink: () => path === resolve('/owned/assets', 'web'),
    }));
    await expect(viewer.open(document)).rejects.toThrow('pdf-assets-unavailable');
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.created).not.toHaveBeenCalled();
    expect(viewer.ownedPids).toEqual([]);
  } finally {
    viewer.stop();
  }
});

it('closes only the windows of a purged record and counts what remains open', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  try {
    await viewer.open({ ...pdfDocument(new AbortController().signal), id: 'purged-doc', recordId: 'purged' });
    await viewer.open({ ...pdfDocument(new AbortController().signal), id: 'kept-doc', recordId: 'kept' });
    expect(viewer.openFor('purged')).toBe(1);
    viewer.closeRecord('purged');
    const [purgedWindow, keptWindow] = mocks.created.mock.calls.map((c) => c[0] as BrowserWindow);
    expect(purgedWindow!.isDestroyed()).toBe(true);
    expect(keptWindow!.isDestroyed()).toBe(false);
    expect(viewer.openFor('purged')).toBe(0);
    expect(viewer.openFor('kept')).toBe(1);
  } finally {
    viewer.stop();
  }
});
it('creates no window for a record closed while its document is still validating', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host'),
    wait = deferredAsset();
  const opening = viewer.open({ ...pdfDocument(new AbortController().signal), recordId: 'purged' }),
    release = await wait();
  viewer.closeRecord('purged');
  release();
  await opening;
  expect(mocks.created).not.toHaveBeenCalled();
  expect(viewer.openFor('purged')).toBe(0);
  viewer.stop();
});

it('embeds a sandboxed PDF surface only in its owning window and revokes it on close', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  const onChange = vi.fn();
  const bounds = { x: 10, y: 20, width: 300, height: 220 };
  try {
    const lease = await viewer.openEmbedded(pdfDocument(new AbortController().signal), parent, bounds, null, onChange);
    expect(lease).toMatch(/^[0-9a-f-]{36}$/);
    const view = mocks.views.mock.lastCall?.[0];
    expect(view).toBeDefined();
    expect(parent.contentView.addChildView).toHaveBeenCalledWith(view);
    expect(view.setBounds).toHaveBeenCalledWith(bounds);
    expect(mocks.created).toHaveBeenCalledTimes(1);
    const foreign = new (await import('electron')).BrowserWindow() as BrowserWindow;
    viewer.updateEmbedded(foreign, lease, null);
    expect(view.setVisible).not.toHaveBeenCalledWith(false);
    expect(viewer.closeEmbedded(foreign, lease)).toBeNull();
    viewer.updateEmbedded(parent, lease, null);
    expect(view.setVisible).toHaveBeenCalledWith(false);
    viewer.closeEmbedded(parent, lease);
    expect(parent.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(view.webContents.close).toHaveBeenCalledOnce();
  } finally {
    viewer.stop();
  }
});

it('rejects late embedded opening after its source record closes', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  const wait = deferredAsset();
  const opening = viewer.openEmbedded(
    { ...pdfDocument(new AbortController().signal), recordId: 'purged' },
    parent,
    { x: 0, y: 0, width: 300, height: 200 },
    null,
    vi.fn(),
  );
  const release = await wait();
  viewer.closeRecord('purged');
  release();
  await expect(opening).rejects.toThrow('pdf-viewer-unavailable');
  expect(mocks.views).not.toHaveBeenCalled();
  viewer.stop();
});

it('maps renderer CSS bounds through owning window zoom and clips to the native content area', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  vi.mocked(parent.webContents.getZoomFactor).mockReturnValue(2);
  try {
    const lease = await viewer.openEmbedded(
      pdfDocument(new AbortController().signal),
      parent,
      { x: 350, y: 250, width: 100, height: 100 },
      null,
      vi.fn(),
    );
    const view = mocks.views.mock.lastCall?.[0];
    expect(view.setBounds).toHaveBeenCalledWith({ x: 700, y: 500, width: 100, height: 100 });
    viewer.closeEmbedded(parent, lease);
  } finally {
    viewer.stop();
  }
});

it('hides an embedded view whose reported pane is wholly outside the content area', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  try {
    const lease = await viewer.openEmbedded(
      pdfDocument(new AbortController().signal),
      parent,
      { x: 0, y: 0, width: 400, height: 300 },
      null,
      vi.fn(),
    );
    const view = mocks.views.mock.lastCall?.[0];
    viewer.updateEmbedded(parent, lease, { x: 900, y: 0, width: 100, height: 100 });
    expect(view.setVisible).toHaveBeenLastCalledWith(false);
    viewer.closeEmbedded(parent, lease);
  } finally {
    viewer.stop();
  }
});

it('accepts only bounded position from the pinned host and restores that position on close', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  const onChange = vi.fn();
  try {
    const lease = await viewer.openEmbedded(
      pdfDocument(new AbortController().signal),
      parent,
      { x: 0, y: 0, width: 400, height: 300 },
      null,
      onChange,
    );
    const view = mocks.views.mock.lastCall?.[0];
    const host = (mocks.load.mock.lastCall?.[0] as string).split('/web/')[0] + '/web/brief-host.js';
    view.webContents.emit('console-message', {
      sourceId: 'file:///untrusted.js',
      message: 'brief-pdf:position:{"page":2,"scale":1.5,"offset":0.4}',
    });
    view.webContents.emit('console-message', {
      sourceId: host,
      message: 'brief-pdf:position:{"page":2,"scale":1.5,"offset":2}',
    });
    expect(viewer.closeEmbedded(parent, lease)).toBeNull();
    const second = await viewer.openEmbedded(
      pdfDocument(new AbortController().signal),
      parent,
      { x: 0, y: 0, width: 400, height: 300 },
      null,
      onChange,
    );
    const active = mocks.views.mock.lastCall?.[0];
    const secondHost = (mocks.load.mock.lastCall?.[0] as string).split('/web/')[0] + '/web/brief-host.js';
    active.webContents.emit('console-message', {
      sourceId: secondHost,
      message: 'brief-pdf:position:{"page":2,"scale":1.5,"offset":0.4}',
    });
    expect(onChange).toHaveBeenLastCalledWith({ phase: 'loading', position: { page: 2, scale: 1.5, offset: 0.4 } });
    expect(viewer.closeEmbedded(parent, second)).toEqual({ page: 2, scale: 1.5, offset: 0.4 });
  } finally {
    viewer.stop();
  }
});

it('reports an unavailable preview and removes the native surface after the loading watchdog expires', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  const onChange = vi.fn();
  try {
    await viewer.openEmbedded(
      pdfDocument(new AbortController().signal),
      parent,
      { x: 0, y: 0, width: 400, height: 300 },
      null,
      onChange,
    );
    vi.advanceTimersByTime(30_000);
    expect(onChange).toHaveBeenLastCalledWith({ phase: 'unavailable', position: null });
    expect(parent.contentView.removeChildView).toHaveBeenCalledOnce();
  } finally {
    viewer.stop();
  }
});

it('releases an embedded document once when its lease closes', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  const onClose = vi.fn();
  try {
    const lease = await viewer.openEmbedded(
      { ...pdfDocument(new AbortController().signal), onClose },
      parent,
      { x: 0, y: 0, width: 400, height: 300 },
      null,
      vi.fn(),
    );
    viewer.closeEmbedded(parent, lease);
    viewer.stop();
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    viewer.stop();
  }
});

it('serves embedded document requests only from its parentless isolated PDF frame', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const parent = new (await import('electron')).BrowserWindow() as BrowserWindow;
  try {
    const lease = await viewer.openEmbedded(
      pdfDocument(new AbortController().signal),
      parent,
      { x: 0, y: 0, width: 400, height: 300 },
      null,
      vi.fn(),
    );
    const view = mocks.views.mock.lastCall?.[0];
    const dedicated = mocks.sessions.mock.lastCall?.[0];
    const request = vi.mocked(dedicated.webRequest.onBeforeRequest).mock.calls[0]![0];
    const url = mocks.load.mock.lastCall?.[0] as string;
    const frame = Object.assign(view.webContents.mainFrame, { parent: null, url });
    const capability = url.split('://')[1]!.split('/')[0]!;
    const documentUrl = `brief-pdf://${capability}/document`;
    const check = (details: object) => {
      const callback = vi.fn();
      request(details, callback);
      return callback.mock.calls[0]?.[0];
    };
    expect(check({ url: documentUrl, webContents: view.webContents, frame, resourceType: 'xhr' })).toEqual({
      cancel: false,
    });
    expect(check({ url: documentUrl, webContents: parent.webContents, frame, resourceType: 'xhr' })).toEqual({
      cancel: true,
    });
    expect(
      check({
        url: documentUrl,
        webContents: view.webContents,
        frame: { ...frame, parent: frame },
        resourceType: 'xhr',
      }),
    ).toEqual({ cancel: true });
    expect(
      check({
        url: documentUrl.replace(capability, 'b'.repeat(64)),
        webContents: view.webContents,
        frame,
        resourceType: 'xhr',
      }),
    ).toEqual({ cancel: true });
    viewer.closeEmbedded(parent, lease);
  } finally {
    viewer.stop();
  }
});

it('releases a full-viewer document once when its window closes or validation fails', async () => {
  const viewer = new PdfViewer('/owned/assets', '/owned/host');
  const onClose = vi.fn();
  const document = { ...pdfDocument(new AbortController().signal), onClose };
  try {
    await Promise.all([viewer.open(document), viewer.open(document)]);
    const window = mocks.created.mock.calls[0]![0] as BrowserWindow;
    window.destroy();
    expect(onClose).toHaveBeenCalledOnce();
    mocks.read.mockRejectedValueOnce(Error('asset failed'));
    await expect(viewer.open({ ...document, id: 'failed' })).rejects.toThrow('asset failed');
    expect(onClose).toHaveBeenCalledTimes(2);
  } finally {
    viewer.stop();
  }
});
