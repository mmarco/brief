/**
 * The main window's renderer watch (app-resilience, refactoring-roadmap-2026-10
 * D9): a gone renderer reloads once per minute, a second loss within the
 * minute is logged and left, and a hung renderer is only logged. The clock is
 * injected; e2e/renderer-crash.spec.ts kills a real renderer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RenderProcessGoneDetails } from 'electron';
import {
  guardChildFrames,
  RENDERER_RELOAD_INTERVAL_MS,
  rendererReloadGate,
  watchRenderer,
  type WatchedContents,
} from './window.js';

class FakeContents implements WatchedContents {
  reloads = 0;
  destroyed = false;
  private readonly listeners = new Map<string, (...args: never[]) => void>();
  on(event: string, listener: (...args: never[]) => void): this {
    this.listeners.set(event, listener);
    return this;
  }
  reload(): void {
    this.reloads++;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  gone(reason: RenderProcessGoneDetails['reason'], exitCode = 9): void {
    (this.listeners.get('render-process-gone') as (e: unknown, d: RenderProcessGoneDetails) => void)(
      {},
      {
        reason,
        exitCode,
      },
    );
  }
  emit(event: 'unresponsive' | 'responsive'): void {
    (this.listeners.get(event) as () => void)();
  }
}

afterEach(() => vi.restoreAllMocks());

describe('rendererReloadGate', () => {
  it('allows the first reload, refuses another within a minute, and allows one after', () => {
    let now = 1_000;
    const gate = rendererReloadGate(() => now);
    expect(gate()).toBe(true);
    now += RENDERER_RELOAD_INTERVAL_MS - 1;
    expect(gate()).toBe(false);
    now += 1;
    expect(gate()).toBe(true);
    now += 10;
    expect(gate()).toBe(false);
  });
});

describe('watchRenderer', () => {
  it('reloads a crashed or killed renderer once, and logs a second loss within the minute without reloading', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let now = 0;
    const contents = new FakeContents();
    watchRenderer(contents, () => now);
    contents.gone('crashed', 11);
    expect(contents.reloads).toBe(1);
    expect(warn).toHaveBeenCalledWith('[window] renderer gone (crashed, exit 11); reloading');
    now += 30_000;
    contents.gone('killed');
    expect(contents.reloads).toBe(1);
    expect(error).toHaveBeenCalledWith('[window] renderer gone twice; not reloading (killed, exit 9)');
    // Every line names the window and carries no page content.
    for (const [line] of [...warn.mock.calls, ...error.mock.calls]) expect(String(line)).toMatch(/^\[window\] /);
  });

  it('reloads again when the next loss comes more than a minute later', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let now = 0;
    const contents = new FakeContents();
    watchRenderer(contents, () => now);
    contents.gone('oom');
    now += RENDERER_RELOAD_INTERVAL_MS + 1;
    contents.gone('crashed');
    expect(contents.reloads).toBe(2);
  });

  it('ignores a clean exit and a destroyed window', () => {
    const contents = new FakeContents();
    watchRenderer(contents, () => 0);
    contents.gone('clean-exit', 0);
    contents.destroyed = true;
    contents.gone('crashed');
    expect(contents.reloads).toBe(0);
  });

  it('watchRenderer calls onGone on a crash but not on clean-exit', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gone = vi.fn();
    const contents = new FakeContents();
    watchRenderer(contents, () => 0, gone);
    contents.gone('clean-exit', 0);
    expect(gone).not.toHaveBeenCalled();
    contents.gone('crashed');
    contents.gone('killed');
    // Both losses reset the launch location, the reloaded one and the one left in its error state.
    expect(gone).toHaveBeenCalledTimes(2);
    expect(contents.reloads).toBe(1);
  });

  it('only logs a renderer that stops answering, and never reloads it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const contents = new FakeContents();
    watchRenderer(contents, () => 0);
    contents.emit('unresponsive');
    contents.emit('responsive');
    expect(contents.reloads).toBe(0);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      '[window] renderer unresponsive; not reloading',
      '[window] renderer responsive again',
    ]);
  });
});

describe('guardChildFrames', () => {
  it('lets a child frame load only the email about:srcdoc and denies child frames every permission', () => {
    let navigate!: (details: { url: string; isMainFrame: boolean; preventDefault(): void }) => void;
    let request!: (c: unknown, p: string, cb: (granted: boolean) => void, d: { isMainFrame: boolean }) => void;
    let check!: (c: unknown, p: string, o: string, d: { isMainFrame: boolean }) => boolean;
    guardChildFrames({
      on: (_event, listener) => (navigate = listener),
      session: {
        setPermissionRequestHandler: (handler) => (request = handler),
        setPermissionCheckHandler: (handler) => (check = handler),
      },
    });
    const attempt = (url: string, isMainFrame: boolean): boolean => {
      const preventDefault = vi.fn();
      navigate({ url, isMainFrame, preventDefault });
      return preventDefault.mock.calls.length === 0;
    };
    expect(attempt('about:srcdoc', false)).toBe(true);
    expect(attempt('https://tracker.example/', false)).toBe(false);
    expect(attempt('about:blank', false)).toBe(false);
    expect(attempt('http://localhost:5173/#/inbox', true)).toBe(true);
    const granted = vi.fn();
    request(null, 'media', granted, { isMainFrame: false });
    request(null, 'clipboard-read', granted, { isMainFrame: true });
    expect(granted.mock.calls).toEqual([[false], [true]]);
    expect(check(null, 'media', 'x', { isMainFrame: false })).toBe(false);
    expect(check(null, 'media', 'x', { isMainFrame: true })).toBe(true);
  });
});
