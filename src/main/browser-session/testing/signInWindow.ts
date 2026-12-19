import type { AttachedBrowser } from '../../../shared/node/browser-session/attach';
import type { BrowserVisibility, VisibleSession, VisibleSessionOutcome } from '../visibility';
import { siteDataBrowser } from './siteDataBrowser';

/** A window boundary for tests that also run where the Chromium fixture is unavailable. */
export function stubSignInWindow(onOpen: () => void): BrowserVisibility {
  const browser = siteDataBrowser as unknown as AttachedBrowser;
  const visibility: Pick<BrowserVisibility, 'openSession' | 'readHidden'> = {
    async openSession<B, T>(session: VisibleSession<B, T>): Promise<VisibleSessionOutcome<T>> {
      const before = session.signal?.aborted ? undefined : await session.before?.(browser);
      if (!session.signal?.aborted) {
        session.shown?.();
        onOpen();
      }
      const ended = session.signal?.aborted ? 'cancelled' : 'closed';
      return { kind: 'ended', ended, value: await session.after(browser, { before, ended }) };
    },
    readHidden: (read) => read(browser),
  };
  return visibility as BrowserVisibility;
}
