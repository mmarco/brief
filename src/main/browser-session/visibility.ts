/**
 * The visible sign-in window (add-browser-session-sources D3, D17). A profile cannot be open twice, so a visible
 * session holds every page lease, stops the hidden Chrome, starts Chrome visible on the tab addresses, waits until that
 * Chrome's process ends, starts Chrome hidden again and only then releases the hold. Hidden work and pending writes of
 * every account wait and do not fail. One visible session runs at a time for all providers: Connect, Reconnect, Repair
 * sign-ins and the WhatsApp pairing share one busy flag, and a second request gets `busy`.
 *
 * The visible Chrome has no DevTools endpoint (Google refuses a sign-in in a Chrome that has one), so Brief cannot see
 * inside the window or close it when a sign-in completes. The user signs in and closes the window. Brief can end the
 * process itself: Cancel (`end` or the caller's signal) and the session timeout. The caller reads who signed in, in the
 * hidden Chrome, before the window opens (`before`) and after it closed (`after`). The hidden restart closes every tab
 * that the user left open (D4).
 */
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import type { BrowserPageLeases } from './leases';
import type { BrowserRuntime } from './runtime';

export interface BrowserVisibilityDeps {
  runtime: Pick<BrowserRuntime, 'start' | 'startVisible' | 'stop' | 'mode'>;
  leases: Pick<BrowserPageLeases, 'holdAll'>;
  /** Attaches to the hidden Chrome. Defaults to `attachBrowser`. */
  attach?(endpoint: string): Promise<AttachedBrowser>;
  /** How long a visible session stays open before Brief ends it. Defaults to `VISIBLE_SESSION_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/** A visible session that the user forgot ends after this long, so hidden work does not wait for ever. */
export const VISIBLE_SESSION_TIMEOUT_MS = 30 * 60_000;

/**
 * How the visible session ended. `closed`: the user closed the window (Chrome quit). `cancelled`: Cancel in Brief.
 * `timeout`: Brief ended it after the session timeout.
 */
export type VisibleSessionEnd = 'closed' | 'cancelled' | 'timeout';

export interface VisibleSession<B, T> {
  /** The addresses of the window's tabs: 1 tab for each address (D17). */
  urls: readonly string[];
  /** Runs in the hidden Chrome before the window opens, while every lease is held. */
  before?(browser: AttachedBrowser): Promise<B>;
  /** Runs in the hidden Chrome after the window closed, while every lease is still held. */
  after(browser: AttachedBrowser, o: { before: B | undefined; ended: VisibleSessionEnd }): Promise<T>;
  /** Cancel: ends the visible Chrome. */
  signal?: AbortSignal;
  /** Called once the visible Chrome started. */
  shown?(): void;
  /**
   * The phase of the session (clarify-source-connection-settings D1): `open` once the visible Chrome started, and
   * `checking` once its process ended. A session that starts no visible Chrome reports nothing.
   */
  onPhase?(phase: VisibleSessionPhase): void;
}

/** The phases that a visible session reports. The caller reports `opening` and `done` itself. */
export type VisibleSessionPhase = 'open' | 'checking';

/** What `openSession` gives: how the visible session ended and what `after` returned, or `busy`. */
export type VisibleSessionOutcome<T> = { kind: 'ended'; ended: VisibleSessionEnd; value: T } | { kind: 'busy' };

export class BrowserVisibility {
  private active = false;
  /** Ends the open visible session with a reason, or null while none is open. */
  private endOpen: ((why: Exclude<VisibleSessionEnd, 'closed'>) => void) | null = null;

  constructor(private readonly deps: BrowserVisibilityDeps) {}

  /** True while a visible session is open or about to open. */
  isVisible(): boolean {
    return this.active;
  }

  /** Cancel: ends the visible Chrome of the open session. Does nothing while no window is open. */
  end(): void {
    this.endOpen?.('cancelled');
  }

  /**
   * Opens 1 visible Chrome window with 1 tab for each address, and resolves with what `after` returns once the window
   * closed and Chrome runs hidden again. Returns `{ kind: 'busy' }` and opens nothing while another visible session
   * is open.
   */
  async open<B, T>(session: VisibleSession<B, T>): Promise<T | { kind: 'busy' }> {
    const outcome = await this.openSession(session);
    return outcome.kind === 'busy' ? outcome : outcome.value;
  }

  /**
   * As `open`, and also returns how the visible session ended, so the caller can tell a cancel from a time limit. A
   * signal that aborts while the hold waits or while `before` reads starts no visible Chrome: `after` then runs with
   * `cancelled`.
   */
  async openSession<B, T>(session: VisibleSession<B, T>): Promise<VisibleSessionOutcome<T>> {
    if (this.active) return { kind: 'busy' };
    this.active = true;
    try {
      const hold = await this.deps.leases.holdAll();
      try {
        const before = session.before && !session.signal?.aborted ? await this.withHidden(session.before) : undefined;
        const ended = await this.showUntilClosed(session.urls, session.signal, session.shown, session.onPhase);
        const value = await this.withHidden((browser) => session.after(browser, { before, ended }));
        return { kind: 'ended', ended, value };
      } finally {
        try {
          if (this.deps.runtime.mode() !== 'hidden') await this.deps.runtime.start('hidden');
        } finally {
          hold.release();
        }
      }
    } finally {
      this.active = false;
    }
  }

  /**
   * Runs `run` in the hidden Chrome while every lease is held, with no window: a read of the signed-in identities that
   * binds a session the user chose in Settings. It shares the busy flag of the visible sessions.
   */
  async readHidden<T>(run: (browser: AttachedBrowser) => Promise<T>): Promise<T | { kind: 'busy' }> {
    if (this.active) return { kind: 'busy' };
    this.active = true;
    try {
      const hold = await this.deps.leases.holdAll();
      try {
        return await this.withHidden(run);
      } finally {
        hold.release();
      }
    } finally {
      this.active = false;
    }
  }

  /** Starts Chrome visible and waits until its process ended. */
  private async showUntilClosed(
    urls: readonly string[],
    signal?: AbortSignal,
    shown?: () => void,
    onPhase?: (phase: VisibleSessionPhase) => void,
  ): Promise<VisibleSessionEnd> {
    if (signal?.aborted) return 'cancelled';
    const { exited } = await this.deps.runtime.startVisible(urls);
    shown?.();
    let ended: VisibleSessionEnd = 'closed';
    const stop = (why: Exclude<VisibleSessionEnd, 'closed'>): void => {
      ended = why;
      void this.deps.runtime.stop().catch(() => undefined);
    };
    this.endOpen = stop;
    const onAbort = (): void => stop('cancelled');
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const timer = setTimeout(() => stop('timeout'), this.deps.timeoutMs ?? VISIBLE_SESSION_TIMEOUT_MS);
    try {
      onPhase?.('open');
      await exited;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      this.endOpen = null;
    }
    onPhase?.('checking');
    return ended;
  }

  private async withHidden<T>(run: (browser: AttachedBrowser) => Promise<T>): Promise<T> {
    const { endpoint } = await this.deps.runtime.start('hidden');
    const browser = await (this.deps.attach ?? attachBrowser)(endpoint);
    try {
      return await run(browser);
    } finally {
      await browser.close().catch(() => undefined);
    }
  }
}
