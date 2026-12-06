/**
 * BootBannerProvider — single-shot React Context for the FDA boot banner.
 *
 * On Brief launch, main computes a one-shot signal:
 *   'fda-granted'      → user just granted FDA; show success banner
 *   'fda-still-denied' → user clicked Restart but probe still denies
 *   null               → silent boot (no banner)
 *
 * The renderer pulls this via brief:getBootBanner exactly once at App
 * mount (the IPC drains the value on read). We hold it in Context so
 * BOTH the App-level redirect (navigate to /settings if banner is set)
 * AND the SettingsPage banner display can read the same value without
 * racing the drain.
 *
 * `clear()` is called by SettingsPage after the user has acknowledged
 * the banner, OR by a timer after ~5s — so navigating away and back
 * doesn't re-show it.
 */

import { brief } from './brief.js';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type BootBanner = 'fda-granted' | 'fda-still-denied' | null;

interface BootBannerContextValue {
  banner: BootBanner;
  clear: () => void;
}

const Ctx = createContext<BootBannerContextValue>({
  banner: null,
  clear: () => {},
});

export function BootBannerProvider({ children }: { children: ReactNode }): JSX.Element {
  const [banner, setBanner] = useState<BootBanner>(null);

  useEffect(() => {
    void brief()
      .getBootBanner()
      .then((b) => {
        if (b) {
          console.log('[FDA] App received bootBanner:', b);
          setBanner(b);
        }
      });
  }, []);

  return <Ctx.Provider value={{ banner, clear: () => setBanner(null) }}>{children}</Ctx.Provider>;
}

export function useBootBanner(): BootBannerContextValue {
  return useContext(Ctx);
}
