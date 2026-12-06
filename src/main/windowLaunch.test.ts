/**
 * The main window opens at its launch destination (complete-uat-ws10-navigation-recovery D1, D2, D6): main resolves
 * the saved location before the renderer loads, records the window's navigations, and resets the location when the
 * renderer is gone. Electron is faked; e2e/launch-location.spec.ts drives a real window.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  windows: [] as FakeWindow[],
}));
interface FakeWindow {
  loadURL: ReturnType<typeof vi.fn>;
  loadFile: ReturnType<typeof vi.fn>;
  listeners: Map<string, (...args: unknown[]) => void>;
  destroyed: boolean;
  emit(event: string, ...args: unknown[]): void;
}
vi.mock('electron', () => ({
  BrowserWindow: class {
    private readonly listeners = new Map<string, (...args: unknown[]) => void>();
    private readonly windowListeners = new Map<string, (...args: unknown[]) => void>();
    destroyed = false;
    loadURL = vi.fn(() => Promise.resolve());
    loadFile = vi.fn(() => Promise.resolve());
    webContents = {
      setWindowOpenHandler: vi.fn(),
      openDevTools: vi.fn(),
      reload: vi.fn(),
      isDestroyed: () => this.destroyed,
      on: (event: string, listener: (...args: unknown[]) => void) => {
        this.listeners.set(event, listener);
      },
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
    };
    constructor() {
      electron.windows.push({
        loadURL: this.loadURL,
        loadFile: this.loadFile,
        listeners: this.listeners,
        destroyed: false,
        emit: (event, ...args) => this.listeners.get(event)?.(...args),
      });
    }
    on(event: string, listener: (...args: unknown[]) => void): void {
      this.windowListeners.set(event, listener);
      if (event === 'closed') closers.push(() => listener());
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    isMinimized(): boolean {
      return false;
    }
    restore(): void {}
    focus(): void {}
  },
  app: { quit: vi.fn(), focus: vi.fn() },
  nativeTheme: {},
  shell: { openExternal: vi.fn() },
}));
const closers: (() => void)[] = [];

const { createMainWindowLifecycle } = await import('./window.js');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const launch = (hrefs: string[]) => {
  const recorder = { navigated: vi.fn(), reset: vi.fn() };
  return { recorder, href: vi.fn(() => Promise.resolve(hrefs.shift() ?? '/')) };
};

afterEach(() => {
  electron.windows.length = 0;
  closers.length = 0;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('createMainWindowLifecycle with a launch destination', () => {
  it('open loads the resolved hash for the dev URL and for loadFile', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    const dev = launch(['/inbox/starred?only=email']);
    createMainWindowLifecycle(true, () => false, 'darwin', dev).open();
    expect(electron.windows[0]!.loadURL).not.toHaveBeenCalled();
    await flush();
    expect(electron.windows[0]!.loadURL).toHaveBeenCalledWith('http://localhost:5173#/inbox/starred?only=email');

    const packaged = launch(['/contact/c1']);
    createMainWindowLifecycle(false, () => false, 'darwin', packaged).open();
    await flush();
    expect(electron.windows[1]!.loadFile).toHaveBeenCalledWith(expect.stringMatching(/index\.html$/), {
      hash: '/contact/c1',
    });

    const today = launch(['/']);
    createMainWindowLifecycle(false, () => false, 'darwin', today).open();
    await flush();
    expect(electron.windows[2]!.loadFile).toHaveBeenCalledWith(expect.stringMatching(/index\.html$/));
  });

  it('activate reopen resolves again', async () => {
    const reopen = launch(['/contacts', '/settings/google']);
    const lifecycle = createMainWindowLifecycle(false, () => false, 'darwin', reopen);
    lifecycle.open();
    await flush();
    closers[0]!();
    lifecycle.show();
    await flush();
    expect(reopen.href).toHaveBeenCalledTimes(2);
    expect(electron.windows[1]!.loadFile).toHaveBeenCalledWith(expect.stringMatching(/index\.html$/), {
      hash: '/settings/google',
    });
  });

  it('records main-frame navigations and resets on a crash, not on a clean exit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const watched = launch(['/']);
    createMainWindowLifecycle(false, () => false, 'darwin', watched).open();
    await flush();
    const window = electron.windows[0]!;
    window.emit('did-navigate', {}, 'file:///index.html#/contacts');
    window.emit('did-navigate-in-page', {}, 'file:///index.html#/content', true);
    window.emit('did-navigate-in-page', {}, 'file:///frame.html#/x', false);
    expect(watched.recorder.navigated.mock.calls).toEqual([
      ['file:///index.html#/contacts', true],
      ['file:///index.html#/content', false],
    ]);
    window.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
    expect(watched.recorder.reset).not.toHaveBeenCalled();
    window.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    expect(watched.recorder.reset).toHaveBeenCalledTimes(1);
  });
});
