/**
 * Main's half of the launch location (complete-uat-ws10-navigation-recovery D1, D2, D6): which route a window
 * opening loads, and how the window's navigations are saved. The clock is fake; nothing here opens a database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLaunchLocationRecorder,
  HOME_HREF,
  LAUNCH_LOCATION_DEADLINE_MS,
  launchHrefOf,
  resolveLaunchHref,
} from './launchLocation';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('resolveLaunchHref', () => {
  it('returns the resolved href', async () => {
    await expect(resolveLaunchHref(() => Promise.resolve({ href: '/contacts' }))).resolves.toBe('/contacts');
  });

  // Value: protects=the home route is still "/", so a location a profile saved before add-inbox-priorities opens the
  // same route, now the Priorities page, with no log line (app-navigation-history "A location saved before this
  // change"); fails_when=the home constant moves to a new route or a saved "/" is logged; why_new=add-inbox-priorities 5.1
  it('opens a saved home location as it is, with no log line', async () => {
    const lines: string[] = [];
    expect(HOME_HREF).toBe('/');
    await expect(
      resolveLaunchHref(() => Promise.resolve({ href: HOME_HREF }), { log: (line) => lines.push(line) }),
    ).resolves.toBe(HOME_HREF);
    expect(lines).toEqual([]);
  });

  it('opens Priorities on failure, null and after 1500 ms with fake timers, ignoring a late answer', async () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    await expect(resolveLaunchHref(() => Promise.reject(new Error('reader gone')), { log })).resolves.toBe(HOME_HREF);
    await expect(resolveLaunchHref(() => undefined, { log })).resolves.toBe(HOME_HREF);
    await expect(
      resolveLaunchHref(() => Promise.resolve({ href: null, reason: 'unavailable' as const }), { log }),
    ).resolves.toBe(HOME_HREF);
    await expect(
      resolveLaunchHref(() => Promise.resolve({ href: null, reason: 'none' as const }), { log }),
    ).resolves.toBe(HOME_HREF);
    vi.useFakeTimers();
    let answer: (value: { href: string }) => void = () => undefined;
    const late = resolveLaunchHref(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      { log },
    );
    await vi.advanceTimersByTimeAsync(LAUNCH_LOCATION_DEADLINE_MS);
    await expect(late).resolves.toBe(HOME_HREF);
    answer({ href: '/contacts' });
    await vi.advanceTimersByTimeAsync(1);
    expect(LAUNCH_LOCATION_DEADLINE_MS).toBe(1500);
    expect(lines).toEqual([
      '[launch] location read failed; opening Priorities',
      '[launch] location read failed; opening Priorities',
      '[launch] location unavailable; opening Priorities',
      '[launch] location read late; opening Priorities',
    ]);
  });
});

describe('launchHrefOf', () => {
  it('recorder normalizes hash to pathname+search', () => {
    expect(launchHrefOf('http://localhost:5173/#/inbox/starred?only=email')).toBe('/inbox/starred?only=email');
    expect(launchHrefOf('file:///app/out/renderer/index.html#/contact/c1')).toBe('/contact/c1');
    expect(launchHrefOf('http://localhost:5173/')).toBe(HOME_HREF);
    expect(launchHrefOf('http://localhost:5173/#/')).toBe(HOME_HREF);
    expect(launchHrefOf('not a url')).toBeNull();
  });

  it('skips /updating and /__debug', () => {
    expect(launchHrefOf('http://localhost:5173/#/updating')).toBeNull();
    expect(launchHrefOf('file:///app/index.html#/__debug')).toBeNull();
  });

  // Value: protects=only main's first-route rule reopens Setup, so a finished Setup never comes back from a saved location (first-run-setup "Skip"); fails_when=the recorder saves /setup and a relaunch after Finish or Skip restores it; why_new=self-contained-mac-install 6.1; seam=launchHrefOf
  it('skips /setup, which main reopens only while Setup is in progress', () => {
    expect(launchHrefOf('file:///app/index.html#/setup')).toBeNull();
  });

  it('writes the home route for an over-long route', () => {
    expect(launchHrefOf(`http://localhost:5173/#/search?q=${'a'.repeat(2048)}`)).toBe(HOME_HREF);
  });
});

describe('createLaunchLocationRecorder', () => {
  const deferred = () => {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  it('keeps only the newest pending href while one write is in flight', async () => {
    const writes: string[] = [];
    const first = deferred();
    const recorder = createLaunchLocationRecorder((href) => {
      writes.push(href);
      return writes.length === 1 ? first.promise : Promise.resolve();
    });
    recorder.navigated('http://x/#/inbox', false);
    recorder.navigated('http://x/#/contacts', false);
    recorder.navigated('http://x/#/settings/google', false);
    recorder.navigated('http://x/#/updating', false);
    expect(writes).toEqual(['/inbox']);
    first.resolve();
    await recorder.drain();
    expect(writes).toEqual(['/inbox', '/settings/google']);
  });

  it('reset writes the home route and ignores the crashed route until the window shows another', async () => {
    const writes: string[] = [];
    const recorder = createLaunchLocationRecorder(async (href) => {
      writes.push(href);
    });
    recorder.navigated('http://x/#/content', false);
    await recorder.drain();
    recorder.reset();
    // The reload reopens the same route, as a document load and again as the router's own history update.
    recorder.navigated('http://x/#/content', true);
    recorder.navigated('http://x/#/content', false);
    await recorder.drain();
    expect(writes).toEqual(['/content', HOME_HREF]);
    recorder.navigated('http://x/#/contacts', false);
    recorder.navigated('http://x/#/content', false);
    await recorder.drain();
    expect(writes).toEqual(['/content', HOME_HREF, '/contacts', '/content']);
  });

  it('error-page Reload to #/ records the home route', async () => {
    const writes: string[] = [];
    const recorder = createLaunchLocationRecorder(async (href) => {
      writes.push(href);
    });
    recorder.navigated('http://x/#/content/bad', false);
    // reloadOnHome: the hash becomes #/, then the document reloads there.
    recorder.navigated('http://x/#/', false);
    recorder.navigated('http://x/#/', true);
    await recorder.drain();
    expect(writes.at(-1)).toBe(HOME_HREF);
  });

  it('drain awaits the in-flight write, and a failed write is logged without a route', async () => {
    const lines: string[] = [];
    const slow = deferred();
    let done = false;
    const recorder = createLaunchLocationRecorder(
      () =>
        slow.promise.then(() => {
          done = true;
        }),
      (line) => lines.push(line),
    );
    recorder.navigated('http://x/#/contacts', false);
    const drained = recorder.drain();
    slow.resolve();
    await drained;
    expect(done).toBe(true);
    const failing = createLaunchLocationRecorder(
      () => Promise.reject(new Error('busy /contacts')),
      (line) => lines.push(line),
    );
    failing.navigated('http://x/#/contacts', false);
    await failing.drain();
    expect(lines).toEqual(['[launch] location not saved']);
  });
});
