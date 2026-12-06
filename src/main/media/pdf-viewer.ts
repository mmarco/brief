/** One local document per sandboxed window. PDF.js owns all viewing controls. */
import {
  BrowserWindow,
  WebContentsView,
  session,
  shell,
  type Protocol,
  type OnBeforeRequestListenerDetails,
} from 'electron';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { open, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { PdfDocument } from './contentMedia';
import type { KnowledgePdfPosition, KnowledgePdfState } from '../../shared/web/knowledge';
import { MediaMemoryMonitor } from './media-memory';
import { mediaResponse } from './sourceMediaProtocol';
import { isAllowedExternalUrl } from '../externalUrls';
import hostLock from '../../../pdfjs-host.lock.json';
import assetLock from '../../../pdfjs-assets.lock.json';
export const PDF_SCHEME = 'brief-pdf';
export function registerPdfScheme(protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PDF_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
    },
  ]);
}
export function pdfRequestPath(url: string, capability: string): string | null {
  const match = /^brief-pdf:\/\/([0-9a-f]{64})\/([a-zA-Z0-9_./-]+)$/.exec(url);
  if (
    !match ||
    match[1] !== capability ||
    match[2]!.split('/').some((part) => !part || part === '../index' || part === '..')
  )
    return null;
  return match[2]!;
}
export function pdfDocumentRequester(
  details: Pick<OnBeforeRequestListenerDetails, 'frame' | 'webContents' | 'resourceType'>,
  window: Pick<BrowserWindow, 'webContents'>,
  viewerUrl: string,
): boolean {
  try {
    return (
      details.webContents === window.webContents &&
      !!details.frame &&
      details.frame === window.webContents.mainFrame &&
      details.frame.parent === null &&
      details.frame.url === viewerUrl &&
      window.webContents.mainFrame.frames.length === 0 &&
      ['xhr', 'other'].includes(details.resourceType)
    );
  } catch {
    return false;
  }
}
async function lockedAsset(root: string, path: string, hash: string): Promise<Buffer> {
  const base = resolve(root);
  let cursor = resolve(base, '..');
  for (const part of [base.slice(cursor.length + 1), ...path.split('/')]) {
    cursor = join(cursor, part);
    const info = await lstat(cursor);
    if (info.isSymbolicLink()) throw Error('pdf-assets-unavailable');
  }
  if (!cursor.startsWith(base + sep)) throw Error('pdf-assets-unavailable');
  const file = await open(cursor, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw Error('pdf-assets-unavailable');
    const bytes = await file.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error('pdf-assets-unavailable');
    return bytes;
  } finally {
    await file.close();
  }
}
const contentType = (path: string): string =>
  path.endsWith('.html')
    ? 'text/html'
    : /\.(mjs|js)$/.test(path)
      ? 'text/javascript'
      : path.endsWith('.css')
        ? 'text/css'
        : path.endsWith('.svg')
          ? 'image/svg+xml'
          : path.endsWith('.wasm')
            ? 'application/wasm'
            : path.endsWith('.json')
              ? 'application/json'
              : path.endsWith('.ftl')
                ? 'text/plain'
                : 'application/octet-stream';
function validPdfPosition(value: KnowledgePdfPosition | null): KnowledgePdfPosition | null {
  if (
    !value ||
    !Number.isSafeInteger(value.page) ||
    value.page < 1 ||
    value.page > 100000 ||
    !Number.isFinite(value.offset) ||
    value.offset < 0 ||
    value.offset > 1 ||
    !(typeof value.scale === 'number'
      ? Number.isFinite(value.scale) && value.scale >= 0.1 && value.scale <= 10
      : ['page-width', 'page-fit', 'auto', 'page-actual'].includes(value.scale))
  )
    return null;
  return { page: value.page, scale: value.scale, offset: value.offset };
}
function parsePdfPosition(json: string): KnowledgePdfPosition | null {
  if (json.length > 256) return null;
  try {
    return validPdfPosition(JSON.parse(json) as KnowledgePdfPosition);
  } catch {
    return null;
  }
}
export class PdfViewer {
  private readonly windows = new Map<string, BrowserWindow>();
  private readonly opening = new Map<string, Promise<void>>();
  private readonly openingDocs = new Map<string, PdfDocument>();
  private readonly windowDocs = new Map<string, PdfDocument>();
  /** The record each document shows, and opens still validating that a record's closure must stop. */
  private readonly records = new Map<string, string>();
  private readonly closing = new Set<{ recordId: string | undefined; closed: boolean }>();
  private readonly embedded = new Map<
    BrowserWindow,
    {
      lease: string;
      recordId: string | undefined;
      view: WebContentsView;
      position: KnowledgePdfPosition | null;
      close: () => void;
    }
  >();
  private readonly embeddedOpening = new Map<BrowserWindow, { recordId: string | undefined; closed: boolean }>();
  private stopped = false;
  constructor(
    private readonly assets: string,
    private readonly host: string,
    private readonly otherPids: () => readonly number[] = () => [],
  ) {}
  get ownedPids(): readonly number[] {
    return [...this.windows.values()]
      .filter((window) => !window.isDestroyed())
      .map((window) => window.webContents.getOSProcessId())
      .concat([...this.embedded.values()].map((entry) => entry.view.webContents.getOSProcessId()))
      .filter((pid) => pid > 0);
  }
  async open(document: PdfDocument): Promise<void> {
    if (this.stopped || document.signal.aborted) {
      document.onClose?.();
      return;
    }
    const pending = this.opening.get(document.id);
    if (pending) {
      if (this.openingDocs.get(document.id) !== document) document.onClose?.();
      return pending;
    }
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        document.onClose?.();
      }
    };
    const ticket = { recordId: document.recordId, closed: false };
    this.closing.add(ticket);
    const task = this.openDocument(document, ticket, release);
    this.opening.set(document.id, task);
    this.openingDocs.set(document.id, document);
    try {
      await task;
    } finally {
      this.closing.delete(ticket);
      if (this.opening.get(document.id) === task) {
        this.opening.delete(document.id);
        this.openingDocs.delete(document.id);
      }
      if (this.windowDocs.get(document.id) !== document) release();
    }
  }
  /** Delete from Brief: close every window of the record, and stop any of its documents still opening. */
  closeRecord(recordId: string): void {
    for (const ticket of this.closing) if (ticket.recordId === recordId) ticket.closed = true;
    for (const ticket of this.embeddedOpening.values()) if (ticket.recordId === recordId) ticket.closed = true;
    for (const entry of this.embedded.values()) if (entry.recordId === recordId) entry.close();
    for (const [id, window] of this.windows)
      if (this.records.get(id) === recordId && !window.isDestroyed()) window.destroy();
  }
  /** How many windows of the record are open. */
  openFor(recordId: string): number {
    return (
      [...this.windows].filter(([id, window]) => this.records.get(id) === recordId && !window.isDestroyed()).length +
      [...this.embedded.values()].filter((entry) => entry.recordId === recordId).length
    );
  }
  async openEmbedded(
    document: PdfDocument,
    window: BrowserWindow,
    bounds: Electron.Rectangle | null,
    position: KnowledgePdfPosition | null,
    onChange: (state: KnowledgePdfState) => void,
  ): Promise<string> {
    if (this.stopped || window.isDestroyed() || document.signal.aborted) {
      document.onClose?.();
      throw Error('pdf-viewer-unavailable');
    }
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        document.onClose?.();
      }
    };
    this.embeddedOpening.get(window) && (this.embeddedOpening.get(window)!.closed = true);
    this.embedded.get(window)?.close();
    const ticket = { recordId: document.recordId, closed: false };
    this.embeddedOpening.set(window, ticket);
    onChange({ phase: 'loading', position: null });
    try {
      await lockedAsset(this.assets, 'web/viewer.html', assetLock.files['web/viewer.html']);
      if (this.stopped || ticket.closed || window.isDestroyed() || document.signal.aborted)
        throw Error('pdf-viewer-unavailable');
      const lease = randomUUID();
      const capability = randomBytes(32).toString('hex');
      const origin = `${PDF_SCHEME}://${capability}`;
      const documentUrl = origin + '/document';
      const initial = validPdfPosition(position);
      const viewerUrl =
        origin +
        '/web/viewer.html?file=' +
        encodeURIComponent(documentUrl) +
        '&briefMode=knowledge' +
        (initial ? '&briefPosition=' + encodeURIComponent(JSON.stringify(initial)) : '');
      const dedicated = session.fromPartition('brief-pdf-' + randomBytes(32).toString('hex'), { cache: false });
      const view = new WebContentsView({
        webPreferences: {
          session: dedicated,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          navigateOnDragDrop: false,
        },
      });
      const abort = new AbortController();
      let currentPosition = initial;
      let loaded = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let memory: MediaMemoryMonitor | undefined;
      const clearTimer = () => {
        if (timer) clearTimeout(timer);
        timer = undefined;
      };
      const armLoading = () => {
        if (!loaded) {
          clearTimer();
          timer = setTimeout(fail, 30000);
        }
      };
      const close = () => {
        if (abort.signal.aborted) return;
        abort.abort();
        release();
        clearTimer();
        memory?.stop();
        document.signal.removeEventListener('abort', close);
        window.removeListener('closed', close);
        window.removeListener('unresponsive', fail);
        if (this.embedded.get(window)?.lease === lease) this.embedded.delete(window);
        if (!window.isDestroyed()) window.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed()) view.webContents.close();
        void dedicated.protocol.unhandle(PDF_SCHEME);
        void dedicated.clearStorageData().catch(() => undefined);
      };
      const fail = () => {
        if (abort.signal.aborted) return;
        onChange({ phase: 'unavailable', position: null });
        close();
      };
      this.embedded.set(window, { lease, recordId: document.recordId, view, position: initial, close });
      try {
        this.installDocumentPolicy(dedicated, view.webContents, capability, viewerUrl, document, abort.signal, fail);
        view.webContents.on('render-process-gone', fail);
        view.webContents.on('console-message', (details) => {
          if (details.sourceId !== origin + '/web/brief-host.js' || abort.signal.aborted) return;
          if (details.message === 'brief-pdf:complete') {
            loaded = true;
            clearTimer();
            onChange({ phase: 'ready', position: currentPosition });
          } else if (details.message === 'brief-pdf:password-open') clearTimer();
          else if (details.message === 'brief-pdf:password-closed') armLoading();
          else if (details.message.startsWith('brief-pdf:position:')) {
            const value = parsePdfPosition(details.message.slice('brief-pdf:position:'.length));
            if (value) {
              currentPosition = value;
              const entry = this.embedded.get(window);
              if (entry?.lease === lease) entry.position = value;
              onChange({ phase: loaded ? 'ready' : 'loading', position: value });
            }
          } else if (details.message === 'brief-pdf:error') {
            fail();
          }
        });
        document.signal.addEventListener('abort', close, { once: true });
        window.once('closed', close);
        window.on('unresponsive', fail);
        memory = new MediaMemoryMonitor(() => [...new Set([...this.ownedPids, ...this.otherPids()])], fail);
        memory.start();
        armLoading();
        window.contentView.addChildView(view);
        this.updateEmbedded(window, lease, bounds);
        void view.webContents.loadURL(viewerUrl).catch(fail);
        return lease;
      } catch {
        close();
        throw Error('pdf-viewer-unavailable');
      }
    } catch {
      release();
      if (!ticket.closed && !document.signal.aborted) onChange({ phase: 'unavailable', position: null });
      throw Error('pdf-viewer-unavailable');
    } finally {
      if (this.embeddedOpening.get(window) === ticket) this.embeddedOpening.delete(window);
    }
  }
  updateEmbedded(window: BrowserWindow, leaseId: string, bounds: Electron.Rectangle | null): void {
    const entry = this.embedded.get(window);
    if (!entry || entry.lease !== leaseId || window.isDestroyed()) return;
    if (!bounds) {
      entry.view.setVisible(false);
      window.webContents.focus();
      return;
    }
    const area = window.getContentBounds();
    const zoom = window.webContents.getZoomFactor();
    if (
      !Number.isFinite(zoom) ||
      zoom <= 0 ||
      ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
    ) {
      entry.view.setVisible(false);
      return;
    }
    const x = Math.max(0, Math.min(Math.trunc(bounds.x * zoom), area.width));
    const y = Math.max(0, Math.min(Math.trunc(bounds.y * zoom), area.height));
    const width = Math.max(0, Math.min(Math.trunc(bounds.width * zoom), area.width - x));
    const height = Math.max(0, Math.min(Math.trunc(bounds.height * zoom), area.height - y));
    if (!width || !height) {
      entry.view.setVisible(false);
      return;
    }
    entry.view.setBounds({ x, y, width, height });
    entry.view.setVisible(true);
  }
  closeEmbedded(window: BrowserWindow, leaseId: string): KnowledgePdfPosition | null {
    const entry = this.embedded.get(window);
    if (!entry || entry.lease !== leaseId) return null;
    const position = entry.position;
    entry.close();
    if (!window.isDestroyed()) window.webContents.focus();
    return position;
  }
  private installDocumentPolicy(
    dedicated: Electron.Session,
    contents: Electron.WebContents,
    capability: string,
    viewerUrl: string,
    document: PdfDocument,
    signal: AbortSignal,
    close: () => void,
  ): void {
    const origin = PDF_SCHEME + '://' + capability;
    dedicated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    dedicated.setPermissionCheckHandler(() => false);
    dedicated.on('will-download', (event) => event.preventDefault());
    dedicated.webRequest.onBeforeRequest((details, callback) => {
      const path = pdfRequestPath(details.url, capability);
      let allowed = false;
      if (!signal.aborted) {
        if (details.url === viewerUrl)
          allowed = details.webContents === contents && details.resourceType === 'mainFrame';
        else if (path === 'document') allowed = pdfDocumentRequester(details, { webContents: contents }, viewerUrl);
        else if (
          path &&
          (Object.hasOwn(assetLock.files, path) || ['web/brief-host.js', 'web/brief-host.css'].includes(path))
        )
          allowed =
            (!details.webContents || details.webContents === contents) &&
            details.resourceType !== 'subFrame' &&
            contents.mainFrame.frames.length === 0;
        else if (details.url.startsWith('blob:' + origin + '/') || details.url.startsWith('data:'))
          allowed =
            (!details.webContents || details.webContents === contents) &&
            !['mainFrame', 'subFrame'].includes(details.resourceType) &&
            contents.mainFrame.frames.length === 0;
      }
      callback({ cancel: !allowed });
    });
    dedicated.protocol.handle(PDF_SCHEME, async (request) => {
      if (signal.aborted || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 403 });
      const path = request.url === viewerUrl ? 'web/viewer.html' : pdfRequestPath(request.url, capability);
      if (path === 'document')
        return mediaResponse(
          {
            open: async () => {
              const opened = await document.open();
              if (!opened) return null;
              if (!signal.aborted) return { ...opened, signal };
              await opened.file.close();
              return null;
            },
          },
          request,
        );
      if (!path) return new Response(null, { status: 403 });
      try {
        let bytes: Buffer;
        if (['web/brief-host.js', 'web/brief-host.css'].includes(path))
          bytes = await lockedAsset(
            this.host,
            path.slice(4),
            (hostLock.files as Record<string, string>)[path.slice(4)]!,
          );
        else {
          const hash = (assetLock.files as Record<string, string>)[path];
          if (!hash) return new Response(null, { status: 403 });
          bytes = await lockedAsset(this.assets, path, hash);
        }
        if (path === 'web/viewer.html')
          bytes = Buffer.from(
            bytes
              .toString()
              .replace('connect-src * blob: data:', "connect-src 'self' blob: data:")
              .replace(
                '<script src="viewer.mjs"',
                '<script src="brief-host.js"></script><link rel="stylesheet" href="brief-host.css"><script src="viewer.mjs"',
              ),
          );
        return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
          headers: {
            'Content-Type': contentType(path),
            'Content-Length': String(bytes.length),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      } catch {
        return new Response(null, { status: 503 });
      }
    });
    const external = (url: string) => {
      if (!isAllowedExternalUrl(url) || signal.aborted || contents.isDestroyed()) return;
      void contents
        .executeJavaScript(
          '(()=>{const action=window.__briefPdfLinkAction;window.__briefPdfLinkAction=null;return action})()',
        )
        .then((action: unknown) => {
          if (!action || typeof action !== 'object') return;
          const value = action as { url?: unknown; time?: unknown };
          if (
            value.url === url &&
            typeof value.time === 'number' &&
            Date.now() - value.time >= 0 &&
            Date.now() - value.time < 1500 &&
            !signal.aborted
          )
            void shell.openExternal(url);
        })
        .catch(() => undefined);
    };
    contents.setWindowOpenHandler((details) => {
      external(details.url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      event.preventDefault();
      external(url);
    });
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('frame-created', (_event, details) => {
      if (details.frame?.parent !== null) close();
    });
  }
  private async openDocument(document: PdfDocument, ticket: { closed: boolean }, release: () => void): Promise<void> {
    const existing = this.windows.get(document.id);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return;
    }
    if (document.signal.aborted) return;
    // Validate executable viewer code before creating the window; remaining
    // immutable assets are checked on every request, including worker/font data.
    await lockedAsset(this.assets, 'web/viewer.html', assetLock.files['web/viewer.html']);
    if (this.stopped || document.signal.aborted || ticket.closed) return;
    const capability = randomBytes(32).toString('hex'),
      origin = `${PDF_SCHEME}://${capability}`;
    const documentUrl = origin + '/document',
      viewerUrl = origin + '/web/viewer.html?file=' + encodeURIComponent(documentUrl);
    const dedicated = session.fromPartition('brief-pdf-' + randomBytes(32).toString('hex'), { cache: false });
    const window = new BrowserWindow({
      width: 1000,
      height: 800,
      title: document.filename,
      show: false,
      webPreferences: {
        session: dedicated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        navigateOnDragDrop: false,
      },
    });
    this.windows.set(document.id, window);
    this.windowDocs.set(document.id, document);
    if (document.recordId !== undefined) this.records.set(document.id, document.recordId);
    const abort = new AbortController();
    const close = () => {
      abort.abort();
      if (!window.isDestroyed()) window.destroy();
    };
    let loaded = false;
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    const armLoading = () => {
      if (loaded) return;
      if (loadTimer) clearTimeout(loadTimer);
      loadTimer = setTimeout(close, 30000);
    };
    armLoading();
    const memory = new MediaMemoryMonitor(() => [...new Set([...this.ownedPids, ...this.otherPids()])], close);
    memory.start();
    window.webContents.on('console-message', (details) => {
      if (details.sourceId !== origin + '/web/brief-host.js') return;
      if (details.message === 'brief-pdf:complete') loaded = true;
      if (details.message === 'brief-pdf:complete' || details.message === 'brief-pdf:password-open') {
        if (loadTimer) clearTimeout(loadTimer);
        loadTimer = undefined;
      } else if (details.message === 'brief-pdf:password-closed') armLoading();
    });
    document.signal.addEventListener('abort', close, { once: true });
    this.installDocumentPolicy(dedicated, window.webContents, capability, viewerUrl, document, abort.signal, close);
    window.webContents.on('render-process-gone', close);
    window.on('unresponsive', close);
    window.once('closed', () => {
      if (loadTimer) clearTimeout(loadTimer);
      memory.stop();
      abort.abort();
      document.signal.removeEventListener('abort', close);
      if (this.windows.get(document.id) === window) {
        this.windows.delete(document.id);
        this.records.delete(document.id);
        this.windowDocs.delete(document.id);
      }
      release();
      void dedicated.protocol.unhandle(PDF_SCHEME);
      void dedicated.clearStorageData().catch(() => undefined);
    });
    try {
      await window.loadURL(viewerUrl);
      if (!abort.signal.aborted) window.show();
    } catch {
      close();
      throw Error('pdf-viewer-unavailable');
    }
  }
  stop(): void {
    this.stopped = true;
    for (const ticket of this.embeddedOpening.values()) ticket.closed = true;
    for (const entry of this.embedded.values()) entry.close();
    for (const window of this.windows.values()) if (!window.isDestroyed()) window.destroy();
    this.windows.clear();
  }
}
