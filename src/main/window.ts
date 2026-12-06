/**
 * Brief's window and the renderer document it loads. index.ts opens it after
 * bootstrap, on a second launch with no window and on macOS `activate`; the
 * IPC registry checks senders against the same document (rendererUrl).
 * `import.meta.dirname` is out/main only because index.ts alone imports this
 * module, so it is bundled into out/main/index.js.
 */
import { BrowserWindow, app, nativeTheme, shell, type RenderProcessGoneDetails } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isAllowedExternalUrl } from './externalUrls.js';
import type { SenderCheck } from './ipc/registry.js';
import type { LaunchLocationRecorder } from './launchLocation.js';
import { EMAIL_FRAME_URL } from './media/frameTree.js';

/**
 * Where a main window opening loads and how its navigations are saved (complete-uat-ws10-navigation-recovery D1–D2,
 * src/main/launchLocation.ts): `href` resolves the saved location (or Priorities) before the renderer loads.
 */
export interface MainWindowLaunch {
  href(): Promise<string>;
  recorder: Pick<LaunchLocationRecorder, 'navigated' | 'reset'>;
}

export function createMainWindow(
  isDev: boolean,
  platform: string = process.platform,
  launch?: MainWindowLaunch,
): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    title: 'Brief',
    webPreferences: {
      // electron-vite emits an ESM preload (`index.mjs`) because package.json
      // has `"type": "module"`. Sandboxed preloads in Electron MUST be CJS —
      // an ESM preload under `sandbox: true` silently fails to register
      // contextBridge, leaving `window.brief` undefined and crashing the
      // renderer with `Cannot read properties of undefined (reading 'getStats')`.
      // contextIsolation still provides the security boundary. Caught by
      // Playwright E2E (e2e/increment-0.spec.ts).
      preload: join(import.meta.dirname, '..', 'preload', 'index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Renderer-initiated window.open / target=_blank goes through the same
  // predicate as the brief:openExternal IPC (src/main/externalUrls.ts) so
  // neither path can be used to invoke arbitrary URL handlers (vscode://,
  // file://, javascript:) via user-controlled content rendered in the
  // renderer.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isAllowedExternalUrl(details.url, platform)) {
      void shell.openExternal(details.url);
    } else {
      console.warn('[main] setWindowOpenHandler refused URL:', details.url);
    }
    return { action: 'deny' };
  });

  guardChildFrames(mainWindow.webContents);

  const recorder = launch?.recorder;
  watchRenderer(mainWindow.webContents, undefined, recorder ? () => recorder.reset() : undefined);
  if (recorder) {
    mainWindow.webContents.on('did-navigate', (_event, url) => recorder.navigated(url, true));
    mainWindow.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) recorder.navigated(url, false);
    });
  }

  const devUrl = isDev ? process.env.ELECTRON_RENDERER_URL : undefined;
  // Priorities is the renderer's own root, so it loads with no hash.
  const load = (href: string): void => {
    const hash = href === '/' ? undefined : href;
    if (devUrl)
      void mainWindow.loadURL(hash ? `${devUrl}#${hash}` : devUrl); // not awaited: this stays synchronous
    else {
      const page = join(import.meta.dirname, '..', 'renderer', 'index.html');
      void (hash ? mainWindow.loadFile(page, { hash }) : mainWindow.loadFile(page)); // not awaited, as above
    }
  };
  if (devUrl) mainWindow.webContents.openDevTools({ mode: 'right' });
  if (launch)
    void launch.href().then((href) => {
      if (!mainWindow.isDestroyed()) load(href);
    });
  else load('/');
  return mainWindow;
}

/** Own the main UI separately from disposable updating, PDF and sign-in windows. */
export function createMainWindowLifecycle(
  isDev: boolean,
  quitSettled: () => boolean,
  platform: string = process.platform,
  launch?: MainWindowLaunch,
): { open(): void; show(): void } {
  let current: BrowserWindow | undefined;
  const open = (): void => {
    if (current && !current.isDestroyed()) return;
    const window = createMainWindow(isDev, platform, launch);
    current = window;
    window.on('closed', () => {
      if (current === window) current = undefined;
    });
    window.on('close', (event) => {
      if (platform === 'darwin' || quitSettled()) return;
      // Keep the composer alive through the existing save/cancel/leave quit gate.
      event.preventDefault();
      app.quit();
    });
  };
  return {
    open,
    show() {
      if (!current || current.isDestroyed()) open();
      if (!current || current.isDestroyed()) return;
      if (current.isMinimized()) current.restore();
      if (platform === 'darwin') app.focus({ steal: true });
      current.focus();
    },
  };
}

/** A gone renderer is reloaded at most once in this many milliseconds (app-resilience). */
export const RENDERER_RELOAD_INTERVAL_MS = 60_000;

/**
 * Whether a renderer that is gone now may be reloaded: yes the first time,
 * and again only once a minute has passed since the last reload. A renderer
 * that dies again at once would otherwise reload in a loop.
 */
export function rendererReloadGate(now: () => number = () => performance.now()): () => boolean {
  let last: number | null = null;
  return () => {
    const at = now();
    if (last !== null && at - last < RENDERER_RELOAD_INTERVAL_MS) return false;
    last = at;
    return true;
  };
}

/** The slice of a window's WebContents the renderer watch uses. */
export interface WatchedContents {
  on(event: 'render-process-gone', listener: (event: unknown, details: RenderProcessGoneDetails) => void): unknown;
  on(event: 'unresponsive' | 'responsive', listener: () => void): unknown;
  reload(): void;
  isDestroyed(): boolean;
}

/**
 * What Brief does when its main window's renderer fails (app-resilience,
 * refactoring-roadmap-2026-10 D9). A renderer that is gone (crashed, killed,
 * out of memory) is reloaded once, at the route it showed: the route lives
 * in the URL's hash, which a reload keeps. Main, the workers and every source
 * run go on untouched. Gone again within a minute, it is left in its error
 * state. A renderer that is alive but not answering is only logged. Log lines
 * carry the reason and exit code, never page content.
 */
/** The slice of WebContents the child-frame guards attach to (a test double in window.test.ts). */
export interface GuardedContents {
  on(
    event: 'will-frame-navigate',
    listener: (details: { url: string; isMainFrame: boolean; preventDefault(): void }) => void,
  ): unknown;
  session: {
    setPermissionRequestHandler(
      handler: (
        contents: unknown,
        permission: string,
        callback: (granted: boolean) => void,
        details: { isMainFrame: boolean },
      ) => void,
    ): void;
    setPermissionCheckHandler(
      handler: (contents: unknown, permission: string, origin: string, details: { isMainFrame: boolean }) => boolean,
    ): void;
  };
}

/**
 * The email original view's frame stays where main put it (native-email-rendering D5): a child frame may navigate only
 * to the email's own `about:srcdoc` load, and no child frame gets a permission. The main frame keeps Electron's
 * default (granted), so nothing changes for Brief's own page.
 */
export function guardChildFrames(contents: GuardedContents): void {
  contents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame && details.url !== EMAIL_FRAME_URL) details.preventDefault();
  });
  contents.session.setPermissionRequestHandler((_contents, _permission, callback, details) =>
    callback(details.isMainFrame),
  );
  contents.session.setPermissionCheckHandler((_contents, _permission, _origin, details) => details.isMainFrame);
}

export function watchRenderer(contents: WatchedContents, now?: () => number, onGone?: () => void): void {
  const mayReload = rendererReloadGate(now);
  contents.on('render-process-gone', (_event, details) => {
    // A clean exit is the window closing, not a failure.
    if (details.reason === 'clean-exit' || contents.isDestroyed()) return;
    // The page that failed is not restored at the next launch (app-resilience); the reload below still opens it.
    onGone?.();
    if (!mayReload()) {
      console.error(`[window] renderer gone twice; not reloading (${details.reason}, exit ${details.exitCode})`);
      return;
    }
    console.warn(`[window] renderer gone (${details.reason}, exit ${details.exitCode}); reloading`);
    contents.reload();
  });
  contents.on('unresponsive', () => console.warn('[window] renderer unresponsive; not reloading'));
  contents.on('responsive', () => console.warn('[window] renderer responsive again'));
}

/**
 * The window shown while the database is compacted at launch
 * (reclaim-profile-storage): the renderer's static `#/updating` page. It has
 * NO preload, so it has no `window.brief` and can send no IPC request; the
 * handlers do not exist yet when it opens. Main closes it when the work ends.
 */
export function createUpdatingWindow(isDev: boolean): { close(): void } {
  const window = new BrowserWindow({
    width: 480,
    height: 240,
    title: 'Brief',
    resizable: false,
    // Closing it would leave Brief with no window and, on macOS, no way to
    // get one back until the rewrite ends; quit (Cmd+Q) is the way out.
    closable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // Paper (tokens.css --brief-paper, light and dark) so the window never
    // flashes white before the page paints. It follows the system appearance;
    // a saved Light/Dark choice that differs from it shows one repaint, since
    // that choice lives in the renderer's storage and main never reads it.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#191a18' : '#f4f3ee',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (isDev && process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#/updating`);
  else void window.loadFile(join(import.meta.dirname, '..', 'renderer', 'index.html'), { hash: '/updating' });
  const close = (): void => {
    app.off('before-quit', close);
    if (!window.isDestroyed()) window.destroy();
  };
  // A quit must never be held by a window that cannot be closed: destroy it first.
  app.on('before-quit', close);
  return { close };
}

/**
 * The renderer document IPC requests must come from (ipc-boundary spec): the
 * dev server in development, the packaged index.html otherwise. Same choice
 * as createMainWindow.
 */
export function rendererUrl(isDev: boolean): string {
  return isDev && process.env.ELECTRON_RENDERER_URL
    ? process.env.ELECTRON_RENDERER_URL
    : pathToFileURL(join(import.meta.dirname, '..', 'renderer', 'index.html')).href;
}

/** What the IPC registry refuses a sender against: a Brief window showing Brief's renderer. */
export function ipcSenderCheck(isDev: boolean): SenderCheck {
  return {
    rendererUrl: () => rendererUrl(isDev),
    isBriefWindow: (contents) => BrowserWindow.fromWebContents(contents) !== null,
  };
}
