/**
 * Main's half of the launch location (complete-uat-ws10-navigation-recovery D1, D2, D6; REV-23). A window opening
 * asks the foreground reader for the saved location (src/db/launchLocation.ts checks that what it names still exists)
 * and loads it, or the home route (Priorities) when there is none, it is unavailable, the read fails or it is late. A
 * late answer never moves the window: the renderer is loaded once, at the answer or at the home route. The recorder
 * saves the main window's navigations, newest first, through one write at a time; a gone renderer resets it to the
 * home route and the route its reload reopens is not saved until the window shows another, so a page that crashes
 * every time cannot trap launches. No line here names a route.
 */
import type { LaunchLocation } from '../db/launchLocation';

/** How long a window opening waits for the saved location before it loads the home route. */
export const LAUNCH_LOCATION_DEADLINE_MS = 1500;
/** The home route: the Priorities page (add-inbox-priorities D10). A location saved before that change keeps it. */
export const HOME_HREF = '/';
const MAX_LENGTH = 2048;
// First-run Setup is reopened by main's first-route rule alone (src/main/setup.ts), never from a saved location.
const NOT_SAVED = new Set(['/updating', '/__debug', '/setup']);

type Log = (line: string) => void;

export async function resolveLaunchHref(
  read: () => Promise<LaunchLocation> | undefined,
  options: { deadlineMs?: number; log?: Log } = {},
): Promise<string> {
  const log = options.log ?? ((line: string) => console.log(line));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), options.deadlineMs ?? LAUNCH_LOCATION_DEADLINE_MS);
  });
  try {
    const pending = read();
    if (!pending) throw new Error('no reader');
    const answer = await Promise.race([pending, late]);
    if (answer === 'late') {
      log('[launch] location read late; opening Priorities');
      return HOME_HREF;
    }
    if (answer.href !== null) return answer.href;
    if (answer.reason === 'unavailable') log('[launch] location unavailable; opening Priorities');
    return HOME_HREF;
  } catch {
    log('[launch] location read failed; opening Priorities');
    return HOME_HREF;
  } finally {
    clearTimeout(timer);
  }
}

/** The route a window URL shows (its hash's path and query), or null for a route that is never saved. */
export function launchHrefOf(url: string): string | null {
  let hash: string;
  try {
    hash = new URL(url).hash.slice(1);
  } catch {
    return null;
  }
  if (hash === '') return HOME_HREF;
  let route: URL;
  try {
    route = new URL(hash, 'http://brief.local');
  } catch {
    return null;
  }
  if (NOT_SAVED.has(route.pathname)) return null;
  const href = `${route.pathname}${route.search}`;
  return href.length > MAX_LENGTH ? HOME_HREF : href;
}

export interface LaunchLocationRecorder {
  /** A main-frame navigation of the main window; `fullLoad` for a document load, false for a hash change. */
  navigated(url: string, fullLoad?: boolean): void;
  /** The renderer is gone: save the home route, and skip the route it showed until the window shows another. */
  reset(): void;
  /** Resolves once every queued write has settled. */
  drain(): Promise<void>;
}

export function createLaunchLocationRecorder(
  write: (href: string) => Promise<void>,
  log: Log = (line) => console.warn(line),
): LaunchLocationRecorder {
  let inFlight: Promise<void> | null = null;
  let pending: string | null = null;
  let shown: string | null = null;
  // The route a gone renderer showed: its reload reopens it (a document load, then the router's own history update),
  // and neither is saved until the window shows another route.
  let crashed: string | null = null;
  const start = (href: string): void => {
    inFlight = write(href)
      .catch(() => log('[launch] location not saved'))
      .then(() => {
        const next: string | null = pending;
        pending = null;
        if (next === null) inFlight = null;
        else start(next);
      });
  };
  // The last route handed to `save`: a history update that keeps the route (state only) writes nothing.
  let saved: string | null = null;
  const save = (href: string): void => {
    if (href === saved) return;
    saved = href;
    if (inFlight) pending = href;
    else start(href);
  };
  return {
    navigated(url) {
      const href = launchHrefOf(url);
      if (href === null) return;
      if (crashed !== null && href === crashed) return;
      crashed = null;
      shown = href;
      save(href);
    },
    reset() {
      crashed = shown;
      save(HOME_HREF);
    },
    async drain() {
      while (inFlight) await inFlight;
    },
  };
}
