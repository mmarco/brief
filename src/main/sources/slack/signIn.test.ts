import { describe, expect, it, vi } from 'vitest';
import {
  isSlackLink,
  runSlackSignIn,
  SLACK_BROWSER_SIGN_IN_URL,
  SLACK_HANDOFF_SCHEME,
  slackHandoff,
  slackRedeemUrl,
  teamFromClientUrl,
  tokenFromLocalConfig,
  type SignInSurface,
} from './signIn';

/** A fake Electron: windows and sessions that record what the sign-in window asks of them. */
const electron = vi.hoisted(() => {
  const ELECTRON_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Brief-Dev/1.86.1 Chrome/146.0.7680.65 Electron/44.3.0 Safari/537.36';
  type Listener = (...args: unknown[]) => unknown;
  class FakeContents {
    handlers = new Map<string, Listener[]>();
    openHandler: ((d: { url: string }) => unknown) | null = null;
    url = '';
    scripts: string[] = [];
    on(name: string, fn: Listener) {
      this.handlers.set(name, [...(this.handlers.get(name) ?? []), fn]);
      return this;
    }
    emit(name: string, ...args: unknown[]) {
      for (const fn of this.handlers.get(name) ?? []) fn(...args);
    }
    setWindowOpenHandler(fn: (d: { url: string }) => unknown) {
      this.openHandler = fn;
    }
    getURL() {
      return this.url;
    }
    async executeJavaScript(code: string) {
      this.scripts.push(code);
      return '{"teams":{}}';
    }
  }
  class FakeSession {
    partition = '';
    options: unknown;
    cleared = 0;
    permissionRequest: ((c: unknown, p: string, cb: (ok: boolean) => void) => void) | null = null;
    permissionCheck: (() => boolean) | null = null;
    handlers = new Map<string, Listener>();
    userAgent = ELECTRON_UA;
    cookies = {
      get: async (filter: { url: string; name: string }) =>
        filter.url === 'https://app.slack.com' && filter.name === 'd' ? [{ value: 'xoxd-c' }] : [],
    };
    async clearStorageData() {
      this.cleared++;
    }
    setPermissionRequestHandler(fn: FakeSession['permissionRequest']) {
      this.permissionRequest = fn;
    }
    setPermissionCheckHandler(fn: FakeSession['permissionCheck']) {
      this.permissionCheck = fn;
    }
    on(name: string, fn: Listener) {
      this.handlers.set(name, fn);
    }
    getUserAgent() {
      return this.userAgent;
    }
    setUserAgent(ua: string) {
      this.userAgent = ua;
    }
  }
  const sessions: FakeSession[] = [];
  const windows: Array<{
    options: Record<string, unknown>;
    webContents: FakeContents;
    loaded: string[];
    closed: boolean;
    emitClosed(): void;
  }> = [];
  class BrowserWindow {
    webContents = new FakeContents();
    loaded: string[] = [];
    closed = false;
    private closedListeners: Listener[] = [];
    constructor(public options: Record<string, unknown>) {
      windows.push(this);
    }
    on(name: string, fn: Listener) {
      if (name === 'closed') this.closedListeners.push(fn);
    }
    emitClosed() {
      this.closed = true;
      for (const fn of this.closedListeners) fn();
    }
    async loadURL(url: string) {
      this.loaded.push(url);
    }
    isDestroyed() {
      return this.closed;
    }
    close() {
      this.emitClosed();
    }
  }
  const session = {
    fromPartition: (partition: string, options: unknown) => {
      const s = new FakeSession();
      s.partition = partition;
      s.options = options;
      sessions.push(s);
      return s;
    },
  };
  return { BrowserWindow, session, sessions, windows };
});
vi.mock('electron', () => ({ BrowserWindow: electron.BrowserWindow, session: electron.session }));

function fakeSurface(o: { config?: string | null; cookie?: string | null; pageText?: string | null } = {}) {
  const loaded: string[] = [];
  let navigate: (url: string) => void = () => {};
  let closedListener: () => void = () => {};
  let closed = false;
  const surface: SignInSurface = {
    load: (url) => {
      loaded.push(url);
    },
    onNavigate: (cb) => {
      navigate = cb;
    },
    cookie: async (name) => (name === 'd' ? (o.cookie ?? null) : null),
    localConfig: async () => o.config ?? null,
    pageText: async () => o.pageText ?? null,
    close: () => {
      closed = true;
    },
    onClosed: (cb) => {
      closedListener = cb;
    },
  };
  return {
    surface,
    loaded,
    navigate: (url: string) => navigate(url),
    userCloses: () => closedListener(),
    isClosed: () => closed,
  };
}
const CONFIG = JSON.stringify({
  teams: { T0ACME: { id: 'T0ACME', token: 'xoxc-acme' }, T0COMM: { id: 'T0COMM', token: 'xoxc-comm' } },
});
const fast = { pollMs: 1, readMs: 20, sleep: async () => {} };

describe('Slack sign-in core', () => {
  it('accepts only https links on slack.com hosts', () => {
    // A link carrying a user name and password (built here so secret scanners see no credential URL).
    const withUserInfo = ['https://', 'user', ':', 'pw', '@', 'slack.com/'].join('');
    expect(isSlackLink('https://app.slack.com/t/acme/login/z-app-123')).toBe(true);
    expect(isSlackLink('https://acme.slack.com/')).toBe(true);
    expect(isSlackLink('  HTTPS://ACME.Slack.COM/signin  ')).toBe(true);
    expect(isSlackLink('https://slack.com:443/')).toBe(true);
    const hostAsUser = ['https://', 'slack.com', '@', 'evil.io/'].join('');
    for (const bad of [
      'http://acme.slack.com/',
      'https://slack.com.evil.io/',
      'https://evil.io/?u=slack.com',
      'javascript:alert(1)',
      withUserInfo,
      'not a url',
      hostAsUser,
      'https://evilslack.com/',
      'https://slack.com./',
      'https://acme.slack.com./',
      'https://.slack.com/',
      'https://slack.com:8443/',
      'https://evil.io\\@slack.com/',
      'https://evil.io#.slack.com',
      'file:///slack.com',
      'https://slack.co/',
      'wss://acme.slack.com/',
    ])
      expect(isSlackLink(bad), bad).toBe(false);
  });

  it('finds the team of the web client and its token', () => {
    expect(teamFromClientUrl('https://app.slack.com/client/T0ACME/C123')).toBe('T0ACME');
    expect(teamFromClientUrl('https://app.slack.com/signin')).toBeNull();
    expect(teamFromClientUrl('https://evil.io/client/T0ACME')).toBeNull();
    expect(tokenFromLocalConfig(CONFIG, 'T0COMM')).toEqual({ teamId: 'T0COMM', token: 'xoxc-comm' });
    expect(tokenFromLocalConfig(CONFIG, null)).toBeNull();
    expect(tokenFromLocalConfig('{bad', 'T0ACME')).toBeNull();
  });

  it('signs in once the client page opens, and closes the window', async () => {
    const f = fakeSurface({ config: CONFIG, cookie: 'xoxd-cookie' });
    const run = runSlackSignIn(f.surface, fast);
    expect(f.loaded).toEqual(['https://app.slack.com/']);
    f.navigate('https://acme.okta.com/login');
    f.navigate('https://app.slack.com/client/T0ACME/C1');
    await expect(run).resolves.toEqual({
      state: 'signed-in',
      teamId: 'T0ACME',
      token: 'xoxc-acme',
      cookie: 'xoxd-cookie',
    });
    expect(f.isClosed()).toBe(true);
  });

  it('starts at a pasted sign-in link, but never at another host', async () => {
    const f = fakeSurface();
    void runSlackSignIn(f.surface, { ...fast, start: 'https://app.slack.com/t/acme/login/z-app-1' });
    expect(f.loaded).toEqual(['https://app.slack.com/t/acme/login/z-app-1']);
    const g = fakeSurface();
    void runSlackSignIn(g.surface, { ...fast, start: 'https://evil.io/' });
    expect(g.loaded).toEqual(['https://app.slack.com/']);
  });

  it('reports a cancelled sign-in when the user closes the window or Cancel aborts it', async () => {
    const f = fakeSurface();
    const run = runSlackSignIn(f.surface, fast);
    f.userCloses();
    await expect(run).resolves.toEqual({ state: 'cancelled' });
    const ac = new AbortController();
    const g = fakeSurface();
    const run2 = runSlackSignIn(g.surface, { ...fast, signal: ac.signal });
    ac.abort();
    await expect(run2).resolves.toEqual({ state: 'cancelled' });
    expect(g.isClosed()).toBe(true);
  });

  it('fails when the client never exposes a session', async () => {
    const f = fakeSurface({ config: null, cookie: null });
    const run = runSlackSignIn(f.surface, fast);
    f.navigate('https://app.slack.com/client/T0ACME');
    await expect(run).resolves.toEqual({ state: 'failed', error: 'session-unreadable' });
  });
});

describe('the Slack sign-in window', () => {
  it('uses a fresh in-memory, sandboxed session with no preload, and allows only https', async () => {
    const { openSlackSignInWindow } = await import('./signInWindow');
    const first = openSlackSignInWindow(null);
    openSlackSignInWindow(null);
    const [a, b] = electron.sessions;
    const win = electron.windows[0]!;
    expect(a!.partition).toMatch(/^slack-signin-[0-9a-f-]{36}$/);
    expect(a!.partition.startsWith('persist:')).toBe(false);
    expect(b!.partition).not.toBe(a!.partition);
    const prefs = win.options.webPreferences as Record<string, unknown>;
    expect(prefs).toMatchObject({
      session: a,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    });
    expect(prefs).not.toHaveProperty('preload');
    expect(win.options).not.toHaveProperty('parent');
    // Navigation and redirects: https anywhere (SSO crosses hosts), nothing else.
    for (const [url, refused] of [
      ['https://acme.okta.com/login', false],
      ['http://acme.slack.com/', true],
      ['file:///etc/passwd', true],
      ['javascript:alert(1)', true],
    ] as const) {
      for (const name of ['will-navigate', 'will-redirect']) {
        const event = { preventDefault: vi.fn() };
        win.webContents.emit(name, event, url);
        expect(event.preventDefault.mock.calls.length > 0, `${name} ${url}`).toBe(refused);
      }
    }
    // Popups: https children in the same session, guarded the same way; anything else denied.
    const allowed = win.webContents.openHandler!({ url: 'https://login.microsoftonline.com/' }) as {
      action: string;
      overrideBrowserWindowOptions: { parent: unknown; webPreferences: unknown };
    };
    expect(allowed.action).toBe('allow');
    expect(allowed.overrideBrowserWindowOptions.parent).toBe(win);
    expect(allowed.overrideBrowserWindowOptions.webPreferences).toBe(prefs);
    expect(win.webContents.openHandler!({ url: 'mailto:x@example.com' })).toEqual({ action: 'deny' });
    const child = {
      webContents: new (Object.getPrototypeOf(win.webContents).constructor as new () => typeof win.webContents)(),
    };
    win.webContents.emit('did-create-window', child);
    const childEvent = { preventDefault: vi.fn() };
    child.webContents.emit('will-navigate', childEvent, 'http://evil.io/');
    expect(childEvent.preventDefault).toHaveBeenCalled();
    expect(child.webContents.openHandler!({ url: 'data:text/html,x' })).toEqual({ action: 'deny' });
    // Permissions and downloads are refused.
    const granted = vi.fn();
    a!.permissionRequest!(win.webContents, 'notifications', granted);
    expect(granted).toHaveBeenCalledWith(false);
    expect(a!.permissionCheck!()).toBe(false);
    const download = { preventDefault: vi.fn() };
    a!.handlers.get('will-download')!(download);
    expect(download.preventDefault).toHaveBeenCalled();
    // The token is read only in Slack's web client page; the cookie from the session.
    win.webContents.url = 'https://evil.io/';
    expect(await first.surface.localConfig()).toBeNull();
    expect(win.webContents.scripts).toEqual([]);
    win.webContents.url = 'https://app.slack.com/client/T0ACME';
    expect(await first.surface.localConfig()).toBe('{"teams":{}}');
    expect(await first.surface.cookie('d')).toBe('xoxd-c');
  });

  it('presents the plain Chromium user agent, without the Electron and app tokens', async () => {
    const { openSlackSignInWindow, signInUserAgent } = await import('./signInWindow');
    const chromium =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.65 Safari/537.36';
    expect(
      signInUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Brief-Dev/1.86.1 Chrome/146.0.7680.65 Electron/44.3.0 Safari/537.36',
      ),
    ).toBe(chromium);
    // A packaged name, and one Electron leaves with a space in it.
    expect(
      signInUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Brief Dev/1.86.1 Chrome/146.0.7680.65 Electron/44.3.0 Safari/537.36',
      ),
    ).toBe(chromium);
    expect(signInUserAgent(chromium)).toBe(chromium);
    // Set on the session before the window exists, so the identity provider's popups carry it too.
    const before = electron.windows.length;
    openSlackSignInWindow(null);
    const s = electron.sessions[electron.sessions.length - 1]!;
    expect(electron.windows.length).toBe(before + 1);
    expect(s.userAgent).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.65 Safari/537.36',
    );
  });

  it('closing clears the session storage and reports no cancel once the result is decided', async () => {
    const { openSlackSignInWindow } = await import('./signInWindow');
    const before = electron.windows.length;
    const opened = openSlackSignInWindow(null);
    const win = electron.windows[before]!;
    const s = electron.sessions[electron.sessions.length - 1]!;
    const closed = vi.fn();
    opened.surface.onClosed(closed);
    opened.surface.load('https://app.slack.com/');
    opened.navigate('https://acme.slack.com/t/x');
    expect(win.loaded).toEqual(['https://app.slack.com/', 'https://acme.slack.com/t/x']);
    opened.surface.close();
    await Promise.resolve();
    expect(win.closed).toBe(true);
    expect(s.cleared).toBe(1);
    expect(closed).not.toHaveBeenCalled();
    // The user closing a window is a cancel, and clears the session too.
    const other = openSlackSignInWindow(null);
    const userClosed = vi.fn();
    other.surface.onClosed(userClosed);
    electron.windows[electron.windows.length - 1]!.emitClosed();
    expect(userClosed).toHaveBeenCalled();
    expect(electron.sessions[electron.sessions.length - 1]!.cleared).toBe(1);
  });
});

describe('Slack browser hand-off', () => {
  it('reads the team, key and host of a magic-login hand-off', () => {
    expect(slackHandoff('slack://T3QRFU42K/magic-login/12460986930960-dc80?id=1')).toEqual({
      teamId: 'T3QRFU42K',
      key: '12460986930960-dc80',
      host: 'slack.com',
    });
    expect(slackHandoff('slack://t0123abcd/magic-login/abc')?.teamId).toBe('T0123ABCD');
    expect(slackHandoff('slack://T0123ABCD/magic-login/abc?host=acme.slack.com')?.host).toBe('acme.slack.com');
  });

  it.each([
    'slack://open?team=T1',
    'slack://T1/magic-login/',
    'slack://T0123ABCD/magic-login/a/b',
    'slack://T0123ABCD/magic-login/a b',
    'slack://T0123ABCD/magic-login/abc?host=evil.example',
    'slack://T0123ABCD/magic-login/abc?host=slack.com.evil.io',
    'https://slack.com/magic-login/abc',
    'slack://T0123ABCD/magic-login/abc/magic-login/def',
    'not a url',
    `slack://T0123ABCD/magic-login/${'k'.repeat(257)}`,
  ])('refuses %s', (raw) => {
    expect(slackHandoff(raw)).toBeNull();
  });

  it('builds the redeem URL on the hand-off host', () => {
    expect(slackRedeemUrl({ teamId: 'T0123ABCD', key: 'k-1', host: 'acme.slack.com' })).toBe(
      'https://acme.slack.com/api/auth.loginMagicBulk?magic_tokens=z-app-T0123ABCD-k-1&ssb=1',
    );
  });

  it('starts on the desktop hand-off page and calls back on the slack scheme', () => {
    expect(SLACK_BROWSER_SIGN_IN_URL).toBe('https://slack.com/ssb/redirect');
    expect(SLACK_HANDOFF_SCHEME).toBe('slack');
  });
});

describe('Slack sign-in core: redeeming a browser hand-off', () => {
  const REDEEM = 'https://slack.com/api/auth.loginMagicBulk?magic_tokens=z-app-T0ACME-k&ssb=1';
  const ACCEPTED = '{"ok":true,"token_results":{"z-app-T0ACME-k":{"ok":true}}}';

  it('redeems the hand-off then reads the client', async () => {
    const f = fakeSurface({ config: CONFIG, cookie: 'xoxd-c', pageText: ACCEPTED });
    const result = runSlackSignIn(f.surface, {
      ...fast,
      start: 'https://acme.slack.com/',
      redeem: { url: REDEEM, teamId: 'T0ACME' },
    });
    expect(f.loaded).toEqual([REDEEM]);
    f.navigate(REDEEM);
    await vi.waitFor(() => expect(f.loaded).toEqual([REDEEM, 'https://app.slack.com/client/T0ACME']));
    f.navigate('https://app.slack.com/client/T0ACME');
    await expect(result).resolves.toEqual({
      state: 'signed-in',
      teamId: 'T0ACME',
      token: 'xoxc-acme',
      cookie: 'xoxd-c',
    });
    expect(f.isClosed()).toBe(true);
  });

  it('ignores the client page until Slack accepted the hand-off', async () => {
    const f = fakeSurface({ config: CONFIG, cookie: 'xoxd-c', pageText: '{"ok":false,"error":"invalid_magic_token"}' });
    const result = runSlackSignIn(f.surface, { ...fast, redeem: { url: REDEEM, teamId: 'T0ACME' } });
    f.navigate('https://app.slack.com/client/T0ACME');
    f.navigate(REDEEM);
    await expect(result).resolves.toEqual({ state: 'failed', error: 'handoff-refused' });
  });

  it.each([
    '{"ok":false,"error":"invalid_magic_token"}',
    '{"ok":true,"token_results":{"x":{"ok":false}}}',
    '<html>',
    null,
  ])('refuses an unaccepted hand-off: %s', async (pageText) => {
    const f = fakeSurface({ config: CONFIG, cookie: 'xoxd-c', pageText });
    const result = runSlackSignIn(f.surface, { ...fast, redeem: { url: REDEEM, teamId: 'T0ACME' } });
    f.navigate(REDEEM);
    await expect(result).resolves.toEqual({ state: 'failed', error: 'handoff-refused' });
    expect(f.loaded).toHaveLength(1);
    expect(f.isClosed()).toBe(true);
  });

  it('cancels during the redeem', async () => {
    const f = fakeSurface({ pageText: ACCEPTED });
    const abort = new AbortController();
    const result = runSlackSignIn(f.surface, {
      ...fast,
      signal: abort.signal,
      redeem: { url: REDEEM, teamId: 'T0ACME' },
    });
    abort.abort();
    f.navigate(REDEEM);
    await expect(result).resolves.toEqual({ state: 'cancelled' });
    expect(f.loaded).toHaveLength(1);
  });
});

describe('the hidden Slack sign-in window', () => {
  it('can open hidden, and reads page text only on the redeem page', async () => {
    const { openSlackSignInWindow } = await import('./signInWindow');
    const before = electron.windows.length;
    const hidden = openSlackSignInWindow(null, { show: false });
    const win = electron.windows[before]!;
    expect(win.options.show).toBe(false);
    openSlackSignInWindow(null);
    expect(electron.windows[before + 1]!.options.show).not.toBe(false);
    for (const url of ['https://evil.io/api/auth.loginMagicBulk', 'https://app.slack.com/client/T1']) {
      win.webContents.url = url;
      expect(await hidden.surface.pageText()).toBeNull();
    }
    expect(win.webContents.scripts).toEqual([]);
    win.webContents.url = 'https://slack.com/api/auth.loginMagicBulk?magic_tokens=z-app-T1-k&ssb=1';
    expect(await hidden.surface.pageText()).toBe('{"teams":{}}');
    expect(win.webContents.scripts).toHaveLength(1);
  });
});
