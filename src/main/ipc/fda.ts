/**
 * Full Disk Access requests (src/main/fda.ts owns the probe and the watcher):
 * probe now, the app bundle path the explainer shows, the one-shot boot
 * banner, the relaunch after a grant, and passive polling while Settings waits.
 */
import { resolve } from 'node:path';
import { probeFda, startFdaWatcher, type BootBanner } from '../fda.js';
import { updatePrefs } from '../prefs-store.js';
import type { SendEvent } from './events.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type FdaRequest = keyof ReturnType<typeof createFdaIpc>;

export interface FdaIpcDeps {
  /** The iMessage chat.db the probe reads (`BRIEF_CHATDB_PATH` overrides it). */
  chatDbPath: () => string;
  prefsPath: () => string;
  /** Drain the boot banner: return it once and clear it. */
  takeBootBanner: () => BootBanner;
  relaunch: () => void;
  execPath: string;
  send: SendEvent;
}

export function createFdaIpc(deps: FdaIpcDeps) {
  let watcher: { stop: () => void } | null = null;
  const stopWatcher = (): void => {
    watcher?.stop();
    watcher = null;
  };
  return {
    // Decides whether the FdaRequestModal is needed at all.
    probeFda: () => probeFda(deps.chatDbPath()),
    // The path the user drags into System Settings: Contents/MacOS/<exe> -> <bundle>.app.
    getAppBundlePath: () => resolve(deps.execPath, '..', '..', '..'),
    getBootBanner: () => {
      const value = deps.takeBootBanner();
      if (value !== null) console.log('[FDA] bootBanner drained: ' + value);
      return value;
    },
    // After the user toggled FDA: the next boot runs evaluateBootFda and shows the result.
    requestFdaRestart: () => {
      console.log('[FDA] requestFdaRestart: setting fda_check_pending=true and relaunching');
      updatePrefs(deps.prefsPath(), { fda_check_pending: true });
      deps.relaunch();
    },
    // Passive polling while an FDA-gated source sits in permission-denied.
    startFdaWatcher: () => {
      if (watcher) {
        console.log('[FDA] startFdaWatcher: already running');
        return false;
      }
      watcher = startFdaWatcher({
        chatDbPath: deps.chatDbPath(),
        onGrant: () => {
          console.log('[FDA] watcher fired onGrant; sending renderer event');
          deps.send('onFdaWatcherGrant');
          watcher = null;
        },
      });
      return true;
    },
    stopFdaWatcher: () => stopWatcher(),
  } satisfies DomainHandlers;
}
