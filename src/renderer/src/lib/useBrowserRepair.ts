/**
 * Repair sign-ins in the renderer (add-browser-session-sources D17): the accounts that need sign-in, the progress of
 * the open repair session, and the start. Only `start`, which the user's Repair sign-ins action calls, asks main to
 * open the browser.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { brief } from './brief.js';
import { useBrowserSignInTakeover } from './browserSignInTakeoverContext.js';
import type { BrowserRepairCandidate, BrowserRepairProgress } from '../../../shared/web/browserSession.js';

export interface BrowserRepairView {
  candidates: readonly BrowserRepairCandidate[];
  /** The progress of the open or the last repair session, or null before the first one. */
  progress: BrowserRepairProgress | null;
  running: boolean;
  /** The last repair could not open Chrome. */
  unavailable: boolean;
  start(): Promise<void>;
}

export function useBrowserRepair(): BrowserRepairView {
  const signIn = useBrowserSignInTakeover();
  const [candidates, setCandidates] = useState<readonly BrowserRepairCandidate[]>([]);
  const [progress, setProgress] = useState<BrowserRepairProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const ticket = useRef(0);
  const read = useCallback(() => {
    const mine = ++ticket.current;
    void Promise.resolve()
      .then(() => brief().browserRepairCandidates())
      .then((next) => {
        if (mine === ticket.current) setCandidates(next.candidates);
      })
      .catch(() => undefined);
  }, []);
  useEffect(read, [read]);
  useEffect(() => brief().onBrowserRepairCandidatesChanged?.(read), [read]);
  useEffect(() => brief().onBrowserRepairProgress?.((next) => setProgress(next)), []);
  const start = useCallback(async () => {
    if (signIn?.isBlocked()) return;
    setRunning(true);
    setUnavailable(false);
    try {
      const work = () => brief().browserRepairStart();
      const result = signIn
        ? await signIn.run(
            {
              mode: 'repair',
              provider: candidates[0]?.account.provider,
              accountCount: candidates.length,
            },
            (requestId) => brief().browserRepairStart(requestId),
          )
        : await work();
      if (result?.kind === 'closed') setProgress(result.progress);
      if (result?.kind === 'unavailable') setUnavailable(true);
    } finally {
      setRunning(false);
      read();
    }
  }, [candidates, read, signIn]);
  return { candidates, progress, running, unavailable, start };
}
