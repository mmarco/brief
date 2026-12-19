/**
 * The sign-in progress (clarify-source-connection-settings D1). Main owns the progress and sends it to the windows on
 * each phase. The hook reads the current value on mount and when the window gets focus, so a window that opened during
 * a sign-in, or that lost an event, shows the true phase. It never infers a phase from a timer.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { brief } from './brief.js';
import type { BrowserProvider, BrowserSignInProgress } from '../../../shared/web/browserSession.js';

const NONE: readonly BrowserSignInProgress[] = [];

export interface SignInProgressOptions {
  /**
   * Gives a result (`done`) only for a provider whose sign-in ran while the surface was mounted: the result stays until
   * the user leaves the page, and an old result does not show on a later visit (SBA "The connect block states the
   * result of a sign-in"). A phase that runs always shows, also for a surface that mounts in the middle.
   */
  sinceMount?: boolean | undefined;
  /** Receives each visible snapshot before React can batch several phases into one render. */
  onProgress?: ((progress: readonly BrowserSignInProgress[]) => void) | undefined;
}

/** The progress of every provider that has one. Setup follows several providers at once. */
export function useBrowserSignInProgressList({
  sinceMount,
  onProgress,
}: SignInProgressOptions = {}): readonly BrowserSignInProgress[] {
  const [list, setList] = useState<readonly BrowserSignInProgress[]>(NONE);
  // The providers whose sign-in this mount saw run. Each event and each read adds to it before it renders, so a sign-in
  // whose phases arrive in 1 batch still counts.
  const ran = useRef(new Set<BrowserProvider>());
  const visible = useCallback(
    (snapshot: readonly BrowserSignInProgress[]) =>
      sinceMount ? snapshot.filter((each) => each.phase !== 'done' || ran.current.has(each.provider)) : snapshot,
    [sinceMount],
  );
  const take = useCallback(
    (next: readonly BrowserSignInProgress[]) => {
      for (const each of next) if (each.phase !== 'done') ran.current.add(each.provider);
      onProgress?.(visible(next));
      setList(next);
    },
    [onProgress, visible],
  );
  // Each read and each event takes a ticket. A read applies only when nothing newer arrived after it started.
  const ticket = useRef(0);
  const read = useCallback(() => {
    const mine = ++ticket.current;
    void Promise.resolve()
      .then(() => brief().browserSignInProgress())
      .then((next) => {
        if (mine === ticket.current) take(next ?? NONE);
      })
      .catch(() => undefined);
  }, [take]);
  useEffect(() => {
    read();
    window.addEventListener('focus', read);
    return () => {
      ticket.current += 1;
      window.removeEventListener('focus', read);
    };
  }, [read]);
  useEffect(
    () =>
      brief().onBrowserSignInProgress?.((next) => {
        ticket.current += 1;
        take(next);
      }),
    [take],
  );
  return visible(list);
}

/** The progress of 1 provider, or null when it has none. */
export function useBrowserSignInProgress(
  provider: BrowserProvider,
  o: SignInProgressOptions = {},
): BrowserSignInProgress | null {
  return useBrowserSignInProgressList(o).find((each) => each.provider === provider) ?? null;
}
