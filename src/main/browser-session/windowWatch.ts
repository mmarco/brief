/**
 * Watches the windows of the visible Chrome (add-browser-session-sources D3). On macOS Chrome keeps running after the
 * user closed its last window, so the visible session would not end. Brief cannot ask that Chrome over DevTools, so it
 * reads the macOS window list: it counts the browser windows that the Chrome process owns. When the process had a
 * window and then has none on 2 reads in a row, the user closed the window, and Brief ends the process as a quit does.
 *
 * The window list gives the owner, layer and size of each window without a permission. Brief reads no window title.
 * A minimized window and a window on another desktop stay in the list, so they do not end the session.
 */
import { execFile } from 'node:child_process';

/** Calls `onAllClosed` once when the process `pid` had a window and then has none. Returns the stop of the watch. */
export type WindowWatch = (pid: number, onAllClosed: () => void) => () => void;

/** A browser window: layer 0 and larger than Chrome's own small helper windows and its menu bar strip. */
const MIN_SIDE = 200;
/**
 * Real Chrome keeps a 500 by 500 window that is never on screen. It is not a browser window. A minimized browser
 * window is also off screen, but it keeps its own, larger size (seen on Chrome and macOS on 2026-12-06).
 */
const HELPER_SIDE = 500;
const POLL_MS = 1_000;
/** Reads with no window in a row before the window counts as closed. */
const EMPTY_READS = 2;

/** The JavaScript for Automation script that prints the count of browser windows of `pid`. */
export function windowCountScript(pid: number): string {
  return [
    "ObjC.import('CoreGraphics');",
    `const pid = ${Math.trunc(pid)};`,
    'const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll | $.kCGWindowListExcludeDesktopElements, 0))) || [];',
    `String(all.filter((w) => w.kCGWindowOwnerPID === pid && w.kCGWindowLayer === 0 && w.kCGWindowBounds && w.kCGWindowBounds.Width >= ${MIN_SIDE} && w.kCGWindowBounds.Height >= ${MIN_SIDE} && (w.kCGWindowIsOnscreen || w.kCGWindowBounds.Width > ${HELPER_SIDE} || w.kCGWindowBounds.Height > ${HELPER_SIDE})).length);`,
  ].join(' ');
}

/** The count of browser windows of `pid` from the macOS window list, or null when the list cannot be read. */
export function macWindowCount(pid: number): Promise<number | null> {
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', windowCountScript(pid)], { timeout: 5_000 }, (error, stdout) => {
      const count = Number(String(stdout).trim());
      resolve(error || !Number.isInteger(count) ? null : count);
    });
  });
}

export interface WindowWatchDeps {
  count(pid: number): Promise<number | null>;
  pollMs?: number;
  setInterval?(fn: () => void, ms: number): unknown;
  clearInterval?(handle: unknown): void;
}

export function createWindowWatch(deps: WindowWatchDeps): WindowWatch {
  const every = deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clear = deps.clearInterval ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));
  return (pid, onAllClosed) => {
    let seen = false;
    let empty = 0;
    let busy = false;
    let stopped = false;
    const handle = every(() => {
      if (busy || stopped) return;
      busy = true;
      void deps
        .count(pid)
        .then((count) => {
          if (stopped || count === null) return;
          if (count > 0) {
            seen = true;
            empty = 0;
            return;
          }
          if (!seen) return;
          empty += 1;
          if (empty >= EMPTY_READS) {
            stopped = true;
            clear(handle);
            onAllClosed();
          }
        })
        .finally(() => (busy = false));
    }, deps.pollMs ?? POLL_MS);
    return () => {
      stopped = true;
      clear(handle);
    };
  };
}

/** The window watch of this platform: the macOS window list on macOS, and none elsewhere. */
export function systemWindowWatch(): WindowWatch {
  if (process.platform !== 'darwin') return () => () => undefined;
  return createWindowWatch({ count: macWindowCount });
}
