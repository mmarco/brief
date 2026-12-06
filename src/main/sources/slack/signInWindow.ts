/**
 * The Electron surface for Slack sign-in (D116): a Brief-owned window on
 * Slack's web sign-in, in an in-memory session (no `persist:` partition, so
 * nothing reaches disk), sandboxed, with no preload and no Brief API. The
 * workspace's identity provider runs in it unchanged: navigation is allowed to
 * any https page (SSO crosses hosts), popups open as child windows in the same
 * session, and anything that is not https is refused, as are permission
 * requests and downloads. Closing it clears the session's storage. The session
 * presents the plain Chromium user agent: identity providers such as Microsoft
 * Entra judge passkey support from it, and refuse one naming Electron.
 */
import { BrowserWindow, session as electronSession, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { isRedeemPage, type SignInSurface } from './signIn.js';

const isHttps = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Electron's default user agent without its own token and the app's
 * (`… (KHTML, like Gecko) Brief-Dev/1.86.1 Chrome/… Electron/44.3.0 Safari/…`),
 * leaving the Chromium tokens as Chrome sends them.
 */
export function signInUserAgent(ua: string): string {
  return ua.replace(/\(KHTML, like Gecko\) .*?(?=Chrome\/)/, '(KHTML, like Gecko) ').replace(/ Electron\/\S+/, '');
}

export interface SlackSignInWindow {
  surface: SignInSurface;
  navigate(url: string): void;
}

/** `show: false` keeps the window hidden while it redeems a browser hand-off (slack-sign-in-macos-sheet, D4). */
export function openSlackSignInWindow(parent: BrowserWindow | null, o: { show?: boolean } = {}): SlackSignInWindow {
  const session: Session = electronSession.fromPartition(`slack-signin-${randomUUID()}`, { cache: false });
  // Nothing beyond pages: no camera, microphone, notifications or other permission, and no downloads.
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.on('will-download', (event) => event.preventDefault());
  // Before any window exists, so the identity provider's popups in this session carry it too.
  session.setUserAgent(signInUserAgent(session.getUserAgent()));
  const webPreferences = {
    session,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: false,
    spellcheck: false,
  };
  const win = new BrowserWindow({
    width: 980,
    height: 760,
    title: 'Sign in to Slack',
    show: o.show ?? true,
    ...(parent ? { parent } : {}),
    webPreferences,
  });
  const navigateListeners: Array<(url: string) => void> = [];
  const closedListeners: Array<() => void> = [];
  const guard = (contents: Electron.WebContents): void => {
    contents.on('will-navigate', (event, url) => {
      if (!isHttps(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isHttps(url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) =>
      isHttps(url)
        ? { action: 'allow', overrideBrowserWindowOptions: { parent: win, webPreferences } }
        : { action: 'deny' },
    );
    contents.on('did-create-window', (child) => guard(child.webContents));
  };
  guard(win.webContents);
  const notify = (url: string): void => {
    for (const l of navigateListeners) l(url);
  };
  win.webContents.on('did-navigate', (_e, url) => notify(url));
  win.webContents.on('did-navigate-in-page', (_e, url) => notify(url));
  win.on('closed', () => {
    void session.clearStorageData().catch(() => {});
    for (const l of closedListeners) l();
  });
  let closing = false;
  const surface: SignInSurface = {
    load: (url) => {
      void win.loadURL(url).catch(() => {});
    },
    onNavigate: (l) => {
      navigateListeners.push(l);
    },
    async cookie(name) {
      const found = await session.cookies.get({ url: 'https://app.slack.com', name });
      return found[0]?.value ?? null;
    },
    async localConfig() {
      if (win.isDestroyed()) return null;
      const url = win.webContents.getURL();
      if (!url.startsWith('https://app.slack.com/')) return null;
      // Read in Slack's own page; the value is parsed in main, never evaluated.
      const value: unknown = await win.webContents.executeJavaScript(
        "(() => { try { return window.localStorage.getItem('localConfig_v2'); } catch { return null; } })()",
        false,
      );
      return typeof value === 'string' ? value : null;
    },
    async pageText() {
      if (win.isDestroyed() || !isRedeemPage(win.webContents.getURL())) return null;
      // Slack's JSON answer as text; parsed in main, never evaluated.
      const value: unknown = await win.webContents.executeJavaScript(
        '(() => (document.body ? document.body.innerText : null))()',
        false,
      );
      return typeof value === 'string' ? value : null;
    },
    close: () => {
      if (closing || win.isDestroyed()) return;
      closing = true;
      // The result is already decided: closing must not report a cancel.
      closedListeners.length = 0;
      win.close();
    },
    onClosed: (l) => {
      closedListeners.push(l);
    },
  };
  return {
    surface,
    navigate: (url) => {
      if (!win.isDestroyed()) void win.loadURL(url).catch(() => {});
    },
  };
}
